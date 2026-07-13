package ie.strix.gnss.nmea;

import java.util.Arrays;

/**
 * A fast, allocation-free NMEA-0183 sentence parser designed for bulk processing of very large
 * (multi-gigabyte) NMEA logs.
 *
 * <p>Unlike the {@link Sentence} class hierarchy (which allocates a sentence object, a
 * {@code String[]} of fields, and boxed field values for every sentence), this parser:</p>
 * <ul>
 * <li>operates directly on a {@code byte[]} containing the raw (ASCII) sentence — no charset
 * decoding, no {@code String} creation;</li>
 * <li>validates the checksum and locates all field boundaries in a single left-to-right scan;</li>
 * <li>parses numbers directly from the buffer into primitives ({@code double}/{@code int}/
 * {@code long}) without any intermediate objects or exceptions-as-control-flow;</li>
 * <li>writes results into per-sentence-type holder objects ({@link Gga}, {@link Rmc}, ...) that
 * are allocated once and reused for every sentence.</li>
 * </ul>
 *
 * <p>After JIT warm-up a parse produces zero garbage, so gigabytes of input can be processed
 * without GC pressure.</p>
 *
 * <p>Field widths are <em>not</em> assumed to be fixed: receivers differ in the number of decimal
 * places emitted for time ({@code hhmmss}, {@code hhmmss.ss}, {@code hhmmss.sss}, ...) and for
 * latitude/longitude minutes (anything from {@code ddmm.mmm} to {@code ddmm.mmmmmmmm}). All
 * numeric fields are parsed with variable width.</p>
 *
 * <p>Missing/empty fields are reported with sentinels rather than nulls or exceptions:
 * {@code -1} for integers and times, {@link Double#NaN} for floating point values, and
 * {@code '\0'} for single-character fields.</p>
 *
 * <p>Typical use:</p>
 * <pre>{@code
 * FastParser parser = new FastParser();
 * int type = parser.parse(buf, offset, length);   // one complete sentence, no line terminator needed
 * if (type == FastParser.TYPE_GGA) {
 *     FastParser.Gga gga = parser.gga;
 *     process(gga.latitude, gga.longitude, gga.timeMicros);
 * }
 * }</pre>
 *
 * <p>The holder objects are overwritten by the next call to {@code parse()}; copy out any values
 * you need to keep. Instances are <em>not</em> thread safe — use one parser per thread.</p>
 *
 * <p>For convenient processing of files/streams see {@link FastNmeaStream}.</p>
 *
 * @author Joe Desbonnet
 */
public final class FastParser {

	/** Sentence validated but not one of the recognized types. Field index is still available. */
	public static final int TYPE_UNKNOWN = 0;
	public static final int TYPE_GGA = 1;
	public static final int TYPE_RMC = 2;
	public static final int TYPE_GSA = 3;
	public static final int TYPE_GSV = 4;
	public static final int TYPE_GST = 5;
	public static final int TYPE_GLL = 6;
	public static final int TYPE_VTG = 7;

	/** Sentence is structurally malformed (no '$', no '*', bad hex checksum digits, ...). */
	public static final int ERROR_SYNTAX = -1;
	/** Sentence checksum does not match its content. */
	public static final int ERROR_CHECKSUM = -2;

	/** Sentinel for absent integer valued fields. */
	public static final int MISSING = -1;

	private static final int ID_GGA = ('G' << 16) | ('G' << 8) | 'A';
	private static final int ID_RMC = ('R' << 16) | ('M' << 8) | 'C';
	private static final int ID_GSA = ('G' << 16) | ('S' << 8) | 'A';
	private static final int ID_GSV = ('G' << 16) | ('S' << 8) | 'V';
	private static final int ID_GST = ('G' << 16) | ('S' << 8) | 'T';
	private static final int ID_GLL = ('G' << 16) | ('L' << 8) | 'L';
	private static final int ID_VTG = ('V' << 16) | ('T' << 8) | 'G';

	private static final double[] POW10 = new double[19];
	static {
		double p = 1.0;
		for (int i = 0; i < POW10.length; i++) {
			POW10[i] = p;
			p *= 10.0;
		}
	}

	public final Gga gga = new Gga();
	public final Rmc rmc = new Rmc();
	public final Gsa gsa = new Gsa();
	public final Gsv gsv = new Gsv();
	public final Gst gst = new Gst();
	public final Gll gll = new Gll();
	public final Vtg vtg = new Vtg();

	/** First character of the talker ID (eg 'G' of "GN"), or '\0' if not available. */
	public char talker0;
	/** Second character of the talker ID (eg 'N' of "GN"), or '\0' if not available. */
	public char talker1;
	/** Constellation implied by the talker ID, or null if unknown. */
	public Constellation constellation;

	private byte[] buf;
	/** Start index of field i (field 0 is the address field, after the '$'). */
	private int[] fieldStart = new int[24];
	private int fieldCount;
	/** Index of the '*' that terminates the data portion. */
	private int starIndex;

	/** Reusable scratch buffer for the parse(String) convenience method. */
	private byte[] scratch = new byte[128];

	/**
	 * Parse one complete NMEA-0183 sentence held in {@code buf[offset..offset+length)}.
	 * Trailing CR/LF within the range is tolerated (anything after the two checksum digits is
	 * ignored).
	 *
	 * @return one of the {@code TYPE_*} constants, or a negative {@code ERROR_*} code.
	 */
	public int parse(final byte[] buf, final int offset, final int length) {
		this.buf = buf;
		final int end = offset + length;

		if (length < 4 || buf[offset] != '$') {
			return ERROR_SYNTAX;
		}

		// Single scan: XOR checksum, record field boundaries, find '*'.
		int[] starts = this.fieldStart;
		int nField = 0;
		starts[nField++] = offset + 1;
		int checksum = 0;
		int star = -1;
		for (int i = offset + 1; i < end; i++) {
			final byte b = buf[i];
			if (b == '*') {
				star = i;
				break;
			}
			checksum ^= b;
			if (b == ',') {
				if (nField == starts.length) {
					starts = this.fieldStart = Arrays.copyOf(starts, nField * 2);
				}
				starts[nField++] = i + 1;
			}
		}

		if (star < 0 || star + 2 >= end) {
			return ERROR_SYNTAX;
		}
		final int hi = hexValue(buf[star + 1]);
		final int lo = hexValue(buf[star + 2]);
		if (hi < 0 || lo < 0) {
			return ERROR_SYNTAX;
		}
		if (((hi << 4) | lo) != checksum) {
			return ERROR_CHECKSUM;
		}

		this.fieldCount = nField;
		this.starIndex = star;

		// Address field: standard sentences are 2-char talker + 3-char formatter.
		final int addrLen = fieldEnd(0) - starts[0];
		if (addrLen >= 2) {
			talker0 = (char) buf[starts[0]];
			talker1 = (char) buf[starts[0] + 1];
			constellation = talkerToConstellation(talker0, talker1);
		} else {
			talker0 = 0;
			talker1 = 0;
			constellation = null;
		}
		if (addrLen != 5) {
			return TYPE_UNKNOWN;
		}

		final int a = starts[0];
		final int id = (buf[a + 2] << 16) | (buf[a + 3] << 8) | buf[a + 4];
		switch (id) {
		case ID_GGA: parseGga(); return TYPE_GGA;
		case ID_RMC: parseRmc(); return TYPE_RMC;
		case ID_GSA: parseGsa(); return TYPE_GSA;
		case ID_GSV: parseGsv(); return TYPE_GSV;
		case ID_GST: parseGst(); return TYPE_GST;
		case ID_GLL: parseGll(); return TYPE_GLL;
		case ID_VTG: parseVtg(); return TYPE_VTG;
		default:     return TYPE_UNKNOWN;
		}
	}

	/**
	 * Convenience wrapper: parse a sentence held in a String. The characters are copied into a
	 * reusable internal buffer (NMEA-0183 is pure ASCII), so this too is allocation free after
	 * warm-up. Prefer the {@code byte[]} form for bulk work.
	 */
	public int parse(final String sentence) {
		final int n = sentence.length();
		if (scratch.length < n) {
			scratch = new byte[Math.max(n, scratch.length * 2)];
		}
		for (int i = 0; i < n; i++) {
			scratch[i] = (byte) sentence.charAt(i);
		}
		return parse(scratch, 0, n);
	}

	// ------------------------------------------------------------------
	// Raw field access (useful for TYPE_UNKNOWN sentences)
	// ------------------------------------------------------------------

	/** Number of fields in the last successfully scanned sentence (field 0 is the address). */
	public int fieldCount() {
		return fieldCount;
	}

	/** Start index (into the caller's buffer) of field {@code i}. */
	public int fieldStart(final int i) {
		return fieldStart[i];
	}

	/** End index (exclusive) of field {@code i}. */
	public int fieldEnd(final int i) {
		return (i + 1 < fieldCount) ? fieldStart[i + 1] - 1 : starIndex;
	}

	/** Field {@code i} as a String. Allocates — intended for diagnostics only. */
	public String fieldAsString(final int i) {
		final int s = fieldStart[i];
		final int e = fieldEnd(i);
		final char[] c = new char[e - s];
		for (int j = s; j < e; j++) {
			c[j - s] = (char) buf[j];
		}
		return new String(c);
	}

	// ------------------------------------------------------------------
	// Per-sentence-type parsers
	// ------------------------------------------------------------------

	private void parseGga() {
		final Gga g = gga;
		g.timeMicros = timeField(1);
		g.latitude = coordField(2, 3);
		g.longitude = coordField(4, 5);
		g.fixQuality = intField(6);
		g.numSatellites = intField(7);
		g.hdop = doubleField(8);
		g.altitude = doubleField(9);
		g.geoidSeparation = doubleField(11);
		g.differentialAge = doubleField(13);
		g.stationId = intField(14);
	}

	private void parseRmc() {
		final Rmc r = rmc;
		r.timeMicros = timeField(1);
		r.status = charField(2);
		r.latitude = coordField(3, 4);
		r.longitude = coordField(5, 6);
		r.speedOverGroundKnots = doubleField(7);
		r.courseOverGround = doubleField(8);
		dateField(9, r);
		r.magneticVariation = doubleField(10);
		if (!Double.isNaN(r.magneticVariation) && charField(11) == 'W') {
			r.magneticVariation = -r.magneticVariation;
		}
		r.mode = charField(12);
		r.navStatus = charField(13);
	}

	private void parseGsa() {
		final Gsa g = gsa;
		g.mode = charField(1);
		g.fixType = intField(2);

		// Standard GSA carries exactly 12 PRN slots (fields 3..14) followed by PDOP,HDOP,VDOP.
		// NMEA 4.11 appends a system ID. Tolerate receivers that emit fewer PRN slots.
		final int dopStart = (fieldCount >= 18) ? 15 : Math.max(3, fieldCount - 3);
		int n = 0;
		for (int i = 0; i < 12; i++) {
			final int f = 3 + i;
			final int prn = (f < dopStart) ? intField(f) : MISSING;
			g.prn[i] = prn;
			if (prn != MISSING) {
				n++;
			}
		}
		g.prnCount = n;
		g.pdop = doubleField(dopStart);
		g.hdop = doubleField(dopStart + 1);
		g.vdop = doubleField(dopStart + 2);
		g.systemId = (fieldCount >= 19) ? hexField(18) : MISSING;
	}

	private void parseGsv() {
		final Gsv g = gsv;
		g.numberOfMessages = intField(1);
		g.messageNumber = intField(2);
		g.satellitesInView = intField(3);

		int nSat = (fieldCount - 4) / 4;
		final int nExtra = (fieldCount - 4) % 4;
		if (nSat > 4) {
			nSat = 4;
		}
		for (int i = 0; i < nSat; i++) {
			final int f = 4 + i * 4;
			g.prn[i] = intField(f);
			g.elevation[i] = intField(f + 1);
			g.azimuth[i] = intField(f + 2);
			g.snr[i] = intField(f + 3);
		}
		g.satelliteCount = nSat;

		// NMEA 4.10+ optional trailing signal ID (hex), 4.11 optional system ID.
		final int tail = 4 + nSat * 4;
		g.signalId = (nExtra > 0) ? hexField(tail) : MISSING;
		g.systemId = (nExtra > 1) ? intField(tail + 1) : MISSING;
	}

	private void parseGst() {
		final Gst g = gst;
		g.timeMicros = timeField(1);
		g.rms = doubleField(2);
		g.stdMajor = doubleField(3);
		g.stdMinor = doubleField(4);
		g.orientation = doubleField(5);
		g.stdLatitude = doubleField(6);
		g.stdLongitude = doubleField(7);
		g.stdAltitude = doubleField(8);
	}

	private void parseGll() {
		final Gll g = gll;
		g.latitude = coordField(1, 2);
		g.longitude = coordField(3, 4);
		g.timeMicros = timeField(5);
		g.status = charField(6);
		g.mode = charField(7);
	}

	private void parseVtg() {
		final Vtg v = vtg;
		v.courseTrue = doubleField(1);
		v.courseMagnetic = doubleField(3);
		v.speedKnots = doubleField(5);
		v.speedKmh = doubleField(7);
		v.mode = charField(9);
	}

	// ------------------------------------------------------------------
	// Primitive field parsers. All tolerate absent fields (index >= fieldCount)
	// and empty fields, returning sentinels. None allocate.
	// ------------------------------------------------------------------

	/** First character of field {@code f}, or '\0' if absent/empty. */
	private char charField(final int f) {
		if (f >= fieldCount) {
			return 0;
		}
		final int s = fieldStart[f];
		return s < fieldEnd(f) ? (char) buf[s] : 0;
	}

	/** Decimal integer (optional leading '-'), or {@link #MISSING} if absent/empty/malformed. */
	private int intField(final int f) {
		if (f >= fieldCount) {
			return MISSING;
		}
		int i = fieldStart[f];
		final int e = fieldEnd(f);
		if (i >= e) {
			return MISSING;
		}
		boolean negative = false;
		if (buf[i] == '-') {
			negative = true;
			i++;
		}
		int value = 0;
		for (; i < e; i++) {
			final int d = buf[i] - '0';
			if (d < 0 || d > 9) {
				return MISSING;
			}
			value = value * 10 + d;
		}
		return negative ? -value : value;
	}

	/** Hexadecimal integer, or {@link #MISSING} if absent/empty/malformed. */
	private int hexField(final int f) {
		if (f >= fieldCount) {
			return MISSING;
		}
		int i = fieldStart[f];
		final int e = fieldEnd(f);
		if (i >= e) {
			return MISSING;
		}
		int value = 0;
		for (; i < e; i++) {
			final int d = hexValue(buf[i]);
			if (d < 0) {
				return MISSING;
			}
			value = (value << 4) | d;
		}
		return value;
	}

	/**
	 * Floating point field (optional sign, variable number of decimals), or {@link Double#NaN}
	 * if absent/empty/malformed.
	 */
	private double doubleField(final int f) {
		if (f >= fieldCount) {
			return Double.NaN;
		}
		int i = fieldStart[f];
		final int e = fieldEnd(f);
		if (i >= e) {
			return Double.NaN;
		}
		boolean negative = false;
		if (buf[i] == '-') {
			negative = true;
			i++;
		} else if (buf[i] == '+') {
			i++;
		}
		long mantissa = 0;
		int fracDigits = 0;
		int digits = 0;
		boolean seenPoint = false;
		for (; i < e; i++) {
			final byte b = buf[i];
			if (b == '.') {
				if (seenPoint) {
					return Double.NaN;
				}
				seenPoint = true;
				continue;
			}
			final int d = b - '0';
			if (d < 0 || d > 9) {
				return Double.NaN;
			}
			if (digits < 18) {
				mantissa = mantissa * 10 + d;
				digits++;
				if (seenPoint) {
					fracDigits++;
				}
			} else if (!seenPoint) {
				// Integer part longer than 18 digits cannot occur in real NMEA data.
				return Double.NaN;
			}
			// Fractional digits beyond 18 significant digits are silently dropped.
		}
		if (digits == 0) {
			return Double.NaN;
		}
		final double value = mantissa / POW10[fracDigits];
		return negative ? -value : value;
	}

	/**
	 * UTC time-of-day field ({@code hhmmss} with any number of fractional second digits) as
	 * microseconds since midnight, or {@code -1} if absent/empty/malformed.
	 */
	private long timeField(final int f) {
		if (f >= fieldCount) {
			return -1;
		}
		int i = fieldStart[f];
		final int e = fieldEnd(f);
		if (e - i < 6) {
			return -1;
		}
		final int hh = twoDigits(i);
		final int mm = twoDigits(i + 2);
		final int ss = twoDigits(i + 4);
		if (hh < 0 || mm < 0 || ss < 0) {
			return -1;
		}
		long micros = (hh * 3600L + mm * 60L + ss) * 1_000_000L;
		i += 6;
		if (i < e) {
			if (buf[i] != '.') {
				return -1;
			}
			i++;
			int scale = 100_000;
			for (; i < e && scale > 0; i++) {
				final int d = buf[i] - '0';
				if (d < 0 || d > 9) {
					return -1;
				}
				micros += d * scale;
				scale /= 10;
			}
			// Digits beyond microsecond resolution are ignored.
		}
		return micros;
	}

	/**
	 * Latitude/longitude field pair in NMEA {@code (d)ddmm.mmmm...} + hemisphere form, with any
	 * number of fractional minute digits, converted to signed decimal degrees (south/west
	 * negative). Returns {@link Double#NaN} if absent/empty/malformed.
	 */
	private double coordField(final int fValue, final int fHemisphere) {
		if (fValue >= fieldCount) {
			return Double.NaN;
		}
		int i = fieldStart[fValue];
		final int e = fieldEnd(fValue);
		if (i >= e) {
			return Double.NaN;
		}
		// Integer part: (d)ddmm — degrees and whole minutes.
		int ddmm = 0;
		int intDigits = 0;
		for (; i < e && buf[i] != '.'; i++) {
			final int d = buf[i] - '0';
			if (d < 0 || d > 9 || intDigits >= 5) {
				return Double.NaN;
			}
			ddmm = ddmm * 10 + d;
			intDigits++;
		}
		// Fractional minutes, variable width.
		long frac = 0;
		int fracDigits = 0;
		if (i < e) {
			for (i++; i < e; i++) {
				final int d = buf[i] - '0';
				if (d < 0 || d > 9) {
					return Double.NaN;
				}
				if (fracDigits < 15) {
					frac = frac * 10 + d;
					fracDigits++;
				}
			}
		}
		final int degrees = ddmm / 100;
		final long wholeMinutes = ddmm % 100;
		// Single floating point division for maximum precision.
		final double value = degrees + (wholeMinutes * POW10[fracDigits] + frac) / (60.0 * POW10[fracDigits]);

		final char hemisphere = charField(fHemisphere);
		return (hemisphere == 'S' || hemisphere == 'W') ? -value : value;
	}

	/** RMC {@code ddmmyy} date field, written into the holder (or -1s if absent/malformed). */
	private void dateField(final int f, final Rmc r) {
		r.day = MISSING;
		r.month = MISSING;
		r.year = MISSING;
		if (f >= fieldCount) {
			return;
		}
		final int i = fieldStart[f];
		if (fieldEnd(f) - i != 6) {
			return;
		}
		final int dd = twoDigits(i);
		final int mm = twoDigits(i + 2);
		final int yy = twoDigits(i + 4);
		if (dd < 0 || mm < 0 || yy < 0) {
			return;
		}
		r.day = dd;
		r.month = mm;
		// Two digit year: same 1978..2077 window as Util.parseNmeaDate().
		r.year = yy < 78 ? 2000 + yy : 1900 + yy;
	}

	private int twoDigits(final int i) {
		final int d1 = buf[i] - '0';
		final int d2 = buf[i + 1] - '0';
		if (d1 < 0 || d1 > 9 || d2 < 0 || d2 > 9) {
			return -1;
		}
		return d1 * 10 + d2;
	}

	private static int hexValue(final byte b) {
		if (b >= '0' && b <= '9') {
			return b - '0';
		}
		if (b >= 'A' && b <= 'F') {
			return b - 'A' + 10;
		}
		if (b >= 'a' && b <= 'f') {
			return b - 'a' + 10;
		}
		return -1;
	}

	private static Constellation talkerToConstellation(final char t0, final char t1) {
		if (t0 != 'G') {
			return null;
		}
		switch (t1) {
		case 'P': return Constellation.GPS;
		case 'L': return Constellation.GLONASS;
		case 'A': return Constellation.GALILEO;
		case 'B': return Constellation.BEIDOU;
		case 'I': return Constellation.NAVIC;
		case 'N': return Constellation.GENERIC;
		default:  return null;
		}
	}

	// ------------------------------------------------------------------
	// Result holders. Plain mutable structs, reused across parse() calls.
	// double fields use NaN for "absent", int/long fields use -1, char fields '\0'.
	// ------------------------------------------------------------------

	/** GGA — GNSS fix data. */
	public static final class Gga {
		/** UTC time-of-fix as microseconds since midnight, -1 if absent. */
		public long timeMicros;
		/** Latitude in signed decimal degrees (north positive), NaN if absent. */
		public double latitude;
		/** Longitude in signed decimal degrees (east positive), NaN if absent. */
		public double longitude;
		/** Fix quality (0=invalid, 1=GPS, 2=DGPS, 4=RTK fixed, 5=RTK float), -1 if absent. */
		public int fixQuality;
		/** Number of satellites used in solution, -1 if absent. */
		public int numSatellites;
		public double hdop;
		/** Antenna altitude above mean sea level (m), NaN if absent. */
		public double altitude;
		/** Geoidal separation (m), NaN if absent. */
		public double geoidSeparation;
		/** Age of differential corrections (s), NaN if absent. */
		public double differentialAge;
		/** Differential reference station ID, -1 if absent. */
		public int stationId;

		/** UTC time-of-fix as milliseconds since midnight, -1 if absent. */
		public int timeMillisInDay() {
			return timeMicros < 0 ? -1 : (int) (timeMicros / 1000);
		}
	}

	/** RMC — recommended minimum navigation data. */
	public static final class Rmc {
		public long timeMicros;
		/** 'A'=valid, 'V'=void, '\0' if absent. */
		public char status;
		public double latitude;
		public double longitude;
		public double speedOverGroundKnots;
		/** Course over ground, degrees true. */
		public double courseOverGround;
		/** Day of month 1..31, -1 if absent. */
		public int day;
		/** Month 1..12, -1 if absent. */
		public int month;
		/** Full four-digit year, -1 if absent. */
		public int year;
		/** Magnetic variation in degrees, west negative, NaN if absent. */
		public double magneticVariation;
		/** NMEA 2.3+ mode indicator, '\0' if absent. */
		public char mode;
		/** NMEA 4.1+ navigation status, '\0' if absent. */
		public char navStatus;

		public int timeMillisInDay() {
			return timeMicros < 0 ? -1 : (int) (timeMicros / 1000);
		}
	}

	/** GSA — DOP and active satellites. */
	public static final class Gsa {
		/** 'M'=manual, 'A'=automatic, '\0' if absent. */
		public char mode;
		/** 1=no fix, 2=2D, 3=3D, -1 if absent. */
		public int fixType;
		/** The 12 PRN slots; unused slots are -1. */
		public final int[] prn = new int[12];
		/** Number of populated PRN slots. */
		public int prnCount;
		public double pdop;
		public double hdop;
		public double vdop;
		/** NMEA 4.11 system ID, -1 if absent. */
		public int systemId;
	}

	/** GSV — satellites in view (one fragment of a multi-sentence report). */
	public static final class Gsv {
		public int numberOfMessages;
		public int messageNumber;
		/** Report-wide satellites-in-view count. */
		public int satellitesInView;
		/** Number of satellite blocks in this sentence (0..4). */
		public int satelliteCount;
		/** Per-satellite data; only indexes 0..satelliteCount-1 are valid. Missing SNR is -1. */
		public final int[] prn = new int[4];
		public final int[] elevation = new int[4];
		public final int[] azimuth = new int[4];
		public final int[] snr = new int[4];
		/** NMEA 4.10+ signal ID (hex), -1 if absent. */
		public int signalId;
		/** NMEA 4.11 system ID, -1 if absent. */
		public int systemId;
	}

	/** GST — pseudorange error statistics. */
	public static final class Gst {
		public long timeMicros;
		public double rms;
		public double stdMajor;
		public double stdMinor;
		/** Error ellipse orientation, degrees true. */
		public double orientation;
		public double stdLatitude;
		public double stdLongitude;
		public double stdAltitude;

		public int timeMillisInDay() {
			return timeMicros < 0 ? -1 : (int) (timeMicros / 1000);
		}
	}

	/** GLL — geographic position. */
	public static final class Gll {
		public double latitude;
		public double longitude;
		public long timeMicros;
		/** 'A'=valid, 'V'=void, '\0' if absent. */
		public char status;
		/** Mode indicator, '\0' if absent. */
		public char mode;

		public int timeMillisInDay() {
			return timeMicros < 0 ? -1 : (int) (timeMicros / 1000);
		}
	}

	/** VTG — course and speed over ground. */
	public static final class Vtg {
		public double courseTrue;
		public double courseMagnetic;
		public double speedKnots;
		public double speedKmh;
		/** Mode indicator, '\0' if absent. */
		public char mode;
	}
}

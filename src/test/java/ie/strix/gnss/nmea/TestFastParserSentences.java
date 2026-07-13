package ie.strix.gnss.nmea;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;

import org.junit.jupiter.api.Test;

/**
 * Tests for {@link FastParser} and {@link FastNmeaStream}, including cross-validation against
 * the legacy {@link Sentence} parser classes.
 */
public class TestFastParserSentences {

	/** Build a valid NMEA sentence from its body (no '$', no checksum) by computing the checksum. */
	private static String nmea(final String body) {
		int checksum = 0;
		for (int i = 0; i < body.length(); i++) {
			checksum ^= body.charAt(i);
		}
		return String.format("$%s*%02X", body, checksum);
	}

	@Test
	public void testGgaHighPrecision() {
		// Modelled on a real Unicore UM980 sentence (8 decimals of minutes, 2 of seconds).
		final String s = nmea("GNGGA,191448.00,5317.00284895,N,00858.95927440,W,1,28,0.6,29.7022,M,57.9853,M,,");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_GGA, p.parse(s));

		assertEquals(Constellation.GENERIC, p.constellation);
		assertEquals((19 * 3600 + 14 * 60 + 48) * 1_000_000L, p.gga.timeMicros);
		assertEquals((19 * 3600 + 14 * 60 + 48) * 1000, p.gga.timeMillisInDay());
		assertEquals(53.0 + (17.00284895 / 60.0), p.gga.latitude, 1e-12);
		assertEquals(-(8.0 + (58.95927440 / 60.0)), p.gga.longitude, 1e-12);
		assertEquals(1, p.gga.fixQuality);
		assertEquals(28, p.gga.numSatellites);
		assertEquals(0.6, p.gga.hdop, 1e-12);
		assertEquals(29.7022, p.gga.altitude, 1e-12);
		assertEquals(57.9853, p.gga.geoidSeparation, 1e-12);
		assertTrue(Double.isNaN(p.gga.differentialAge));
		assertEquals(FastParser.MISSING, p.gga.stationId);
	}

	@Test
	public void testGgaLowPrecision() {
		// Classic low-precision GGA: integer seconds, 3 decimals of minutes.
		final String s = nmea("GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_GGA, p.parse(s));

		assertEquals(Constellation.GPS, p.constellation);
		assertEquals((12 * 3600 + 35 * 60 + 19) * 1_000_000L, p.gga.timeMicros);
		assertEquals(48.0 + 7.038 / 60.0, p.gga.latitude, 1e-12);
		assertEquals(11.0 + 31.000 / 60.0, p.gga.longitude, 1e-12);
		assertEquals(8, p.gga.numSatellites);
		assertEquals(545.4, p.gga.altitude, 1e-12);
	}

	@Test
	public void testGgaNoFix() {
		// u-blox style no-fix sentence: most fields empty.
		final String s = nmea("GPGGA,,,,,,0,00,99.99,,,,,,");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_GGA, p.parse(s));

		assertEquals(-1, p.gga.timeMicros);
		assertTrue(Double.isNaN(p.gga.latitude));
		assertTrue(Double.isNaN(p.gga.longitude));
		assertEquals(0, p.gga.fixQuality);
		assertEquals(0, p.gga.numSatellites);
		assertEquals(99.99, p.gga.hdop, 1e-12);
		assertTrue(Double.isNaN(p.gga.altitude));
	}

	@Test
	public void testTimePrecisionVariants() {
		final FastParser p = new FastParser();
		final long base = (1 * 3600 + 2 * 60 + 3) * 1_000_000L;

		assertEquals(FastParser.TYPE_GGA, p.parse(nmea("GPGGA,010203,,,,,0,,,,,,,,")));
		assertEquals(base, p.gga.timeMicros);

		assertEquals(FastParser.TYPE_GGA, p.parse(nmea("GPGGA,010203.5,,,,,0,,,,,,,,")));
		assertEquals(base + 500_000, p.gga.timeMicros);

		assertEquals(FastParser.TYPE_GGA, p.parse(nmea("GPGGA,010203.25,,,,,0,,,,,,,,")));
		assertEquals(base + 250_000, p.gga.timeMicros);

		assertEquals(FastParser.TYPE_GGA, p.parse(nmea("GPGGA,010203.125,,,,,0,,,,,,,,")));
		assertEquals(base + 125_000, p.gga.timeMicros);

		assertEquals(FastParser.TYPE_GGA, p.parse(nmea("GPGGA,010203.123456,,,,,0,,,,,,,,")));
		assertEquals(base + 123_456, p.gga.timeMicros);
	}

	@Test
	public void testCoordinatePrecisionVariants() {
		final FastParser p = new FastParser();

		// 2 decimals of minutes.
		assertEquals(FastParser.TYPE_GLL, p.parse(nmea("GPGLL,4916.45,N,12311.12,W,225444,A,A")));
		assertEquals(49.0 + 16.45 / 60.0, p.gll.latitude, 1e-12);
		assertEquals(-(123.0 + 11.12 / 60.0), p.gll.longitude, 1e-12);

		// 8 decimals of minutes.
		assertEquals(FastParser.TYPE_GLL, p.parse(nmea("GPGLL,5316.89755755,N,00859.58729342,W,120000.00,A,A")));
		assertEquals(53.28162596, p.gll.latitude, 1e-9);
		assertEquals(-8.993121557, p.gll.longitude, 1e-9);

		// Southern/eastern hemispheres.
		assertEquals(FastParser.TYPE_GLL, p.parse(nmea("GPGLL,3751.65,S,14507.36,E,225444,A,A")));
		assertEquals(-(37.0 + 51.65 / 60.0), p.gll.latitude, 1e-12);
		assertEquals(145.0 + 7.36 / 60.0, p.gll.longitude, 1e-12);
	}

	@Test
	public void testRmc() {
		final String s = nmea("GNRMC,191448.00,A,5317.00284895,N,00858.95927440,W,0.001,184.5,100725,2.9,W,A,C");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_RMC, p.parse(s));

		assertEquals('A', p.rmc.status);
		assertEquals(53.0 + 17.00284895 / 60.0, p.rmc.latitude, 1e-12);
		assertEquals(-(8.0 + 58.95927440 / 60.0), p.rmc.longitude, 1e-12);
		assertEquals(0.001, p.rmc.speedOverGroundKnots, 1e-12);
		assertEquals(184.5, p.rmc.courseOverGround, 1e-12);
		assertEquals(10, p.rmc.day);
		assertEquals(7, p.rmc.month);
		assertEquals(2025, p.rmc.year);
		assertEquals(-2.9, p.rmc.magneticVariation, 1e-12);
		assertEquals('A', p.rmc.mode);
		assertEquals('C', p.rmc.navStatus);
	}

	@Test
	public void testVtg() {
		final String s = nmea("GPVTG,054.7,T,034.4,M,005.5,N,010.2,K,A");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_VTG, p.parse(s));
		assertEquals(54.7, p.vtg.courseTrue, 1e-12);
		assertEquals(34.4, p.vtg.courseMagnetic, 1e-12);
		assertEquals(5.5, p.vtg.speedKnots, 1e-12);
		assertEquals(10.2, p.vtg.speedKmh, 1e-12);
		assertEquals('A', p.vtg.mode);
	}

	@Test
	public void testGst() {
		final String s = nmea("GPGST,024603.00,1.7,0.9,1.2,45.0,0.8,1.1,1.9");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_GST, p.parse(s));
		assertEquals((2 * 3600 + 46 * 60 + 3) * 1_000_000L, p.gst.timeMicros);
		assertEquals(1.7, p.gst.rms, 1e-12);
		assertEquals(0.9, p.gst.stdMajor, 1e-12);
		assertEquals(1.2, p.gst.stdMinor, 1e-12);
		assertEquals(45.0, p.gst.orientation, 1e-12);
		assertEquals(0.8, p.gst.stdLatitude, 1e-12);
		assertEquals(1.1, p.gst.stdLongitude, 1e-12);
		assertEquals(1.9, p.gst.stdAltitude, 1e-12);
	}

	@Test
	public void testGsa() {
		final String s = nmea("GPGSA,A,3,04,05,09,12,24,25,29,31,,,,,1.8,1.0,1.5");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_GSA, p.parse(s));
		assertEquals('A', p.gsa.mode);
		assertEquals(3, p.gsa.fixType);
		assertEquals(8, p.gsa.prnCount);
		assertEquals(4, p.gsa.prn[0]);
		assertEquals(31, p.gsa.prn[7]);
		assertEquals(FastParser.MISSING, p.gsa.prn[8]);
		assertEquals(1.8, p.gsa.pdop, 1e-12);
		assertEquals(1.0, p.gsa.hdop, 1e-12);
		assertEquals(1.5, p.gsa.vdop, 1e-12);
		assertEquals(FastParser.MISSING, p.gsa.systemId);

		// NMEA 4.11 variant with trailing system ID.
		final String s411 = nmea("GNGSA,A,3,04,05,09,12,24,25,29,31,,,,,1.8,1.0,1.5,1");
		assertEquals(FastParser.TYPE_GSA, p.parse(s411));
		assertEquals(1, p.gsa.systemId);
		assertEquals(8, p.gsa.prnCount);
		assertEquals(1.5, p.gsa.vdop, 1e-12);
	}

	@Test
	public void testGsv() {
		final String s = nmea("GPGSV,3,1,11,05,20,182,27,13,58,108,46,14,42,067,45,15,80,237,46");
		final FastParser p = new FastParser();
		assertEquals(FastParser.TYPE_GSV, p.parse(s));
		assertEquals(3, p.gsv.numberOfMessages);
		assertEquals(1, p.gsv.messageNumber);
		assertEquals(11, p.gsv.satellitesInView);
		assertEquals(4, p.gsv.satelliteCount);
		assertEquals(5, p.gsv.prn[0]);
		assertEquals(20, p.gsv.elevation[0]);
		assertEquals(182, p.gsv.azimuth[0]);
		assertEquals(27, p.gsv.snr[0]);
		assertEquals(15, p.gsv.prn[3]);
		assertEquals(46, p.gsv.snr[3]);
		assertEquals(FastParser.MISSING, p.gsv.signalId);

		// NMEA 4.10+ with signal ID and empty SNR.
		final String s41 = nmea("GAGSV,2,2,05,27,11,073,,7");
		assertEquals(FastParser.TYPE_GSV, p.parse(s41));
		assertEquals(Constellation.GALILEO, p.constellation);
		assertEquals(1, p.gsv.satelliteCount);
		assertEquals(27, p.gsv.prn[0]);
		assertEquals(FastParser.MISSING, p.gsv.snr[0]);
		assertEquals(7, p.gsv.signalId);
	}

	@Test
	public void testErrorsAndUnknown() {
		final FastParser p = new FastParser();

		// Corrupted checksum.
		assertEquals(FastParser.ERROR_CHECKSUM,
				p.parse("$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*00"));

		// Structural problems.
		assertEquals(FastParser.ERROR_SYNTAX, p.parse("GPGGA,123519"));
		assertEquals(FastParser.ERROR_SYNTAX, p.parse("$GPGGA,123519,no-star"));
		assertEquals(FastParser.ERROR_SYNTAX, p.parse("$GPGGA,x*ZZ")); // non-hex checksum digits
		assertEquals(FastParser.ERROR_SYNTAX, p.parse("$GPGGA,x*1")); // truncated checksum
		assertEquals(FastParser.ERROR_SYNTAX, p.parse(""));

		// Valid checksum but unrecognized sentence type.
		assertEquals(FastParser.TYPE_UNKNOWN, p.parse(nmea("GPZDA,160012.71,11,03,2004,-1,00")));
		assertEquals(Constellation.GPS, p.constellation);
		assertEquals(FastParser.TYPE_UNKNOWN, p.parse(nmea("PUBX,00,081350.00,4717.113210,N")));

		// Corrupted body characters must be detected via checksum.
		final String good = nmea("GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,");
		final String corrupted = good.replace("4807", "4907");
		assertEquals(FastParser.ERROR_CHECKSUM, p.parse(corrupted));
	}

	@Test
	public void testMalformedNumericFieldsAreSentinels() {
		final FastParser p = new FastParser();
		// Junk in numeric fields must not throw, just yield sentinels.
		assertEquals(FastParser.TYPE_GGA, p.parse(nmea("GPGGA,badtime,bad,N,bad,E,x,y,z,w,M,v,M,,")));
		assertEquals(-1, p.gga.timeMicros);
		assertTrue(Double.isNaN(p.gga.latitude));
		assertTrue(Double.isNaN(p.gga.longitude));
		assertEquals(FastParser.MISSING, p.gga.fixQuality);
		assertEquals(FastParser.MISSING, p.gga.numSatellites);
		assertTrue(Double.isNaN(p.gga.hdop));
	}

	/**
	 * Cross-validate FastParser against the legacy Sentence-based parser on GGA and RMC.
	 */
	@Test
	public void testAgreesWithLegacyParser() throws Exception {
		final String[] sentences = {
				nmea("GNGGA,191448.00,5317.00284895,N,00858.95927440,W,1,28,0.6,29.7022,M,57.9853,M,,"),
				nmea("GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,"),
				nmea("GPGGA,001043.00,4404.14036,N,12118.85961,W,1,12,0.98,1113.0,M,-21.3,M,,"),
				nmea("GNGGA,061731.00,3150.788156,N,11711.922383,E,4,27,0.5,98.1376,M,-0.334,M,1.0,0"),
		};
		final FastParser p = new FastParser();
		for (final String s : sentences) {
			final GGA legacy = new GGA(s);
			assertEquals(FastParser.TYPE_GGA, p.parse(s), s);
			assertEquals(legacy.getTimeInDay(), p.gga.timeMillisInDay(), s);
			assertEquals(legacy.getLatitude(), p.gga.latitude, 1e-9, s);
			assertEquals(legacy.getLongitude(), p.gga.longitude, 1e-9, s);
			assertEquals(legacy.getFixType().intValue(), p.gga.fixQuality, s);
			assertEquals(legacy.getNSat().intValue(), p.gga.numSatellites, s);
			assertEquals(legacy.getHdop(), p.gga.hdop, 1e-9, s);
			assertEquals(legacy.getAltitude(), p.gga.altitude, 1e-9, s);
		}

		final String rmcStr = nmea("GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W");
		final RMC legacyRmc = new RMC(rmcStr);
		assertEquals(FastParser.TYPE_RMC, p.parse(rmcStr));
		assertEquals(legacyRmc.getTimeInDay(), p.rmc.timeMillisInDay());
		assertEquals(legacyRmc.getLatitude(), p.rmc.latitude, 1e-9);
		assertEquals(legacyRmc.getLongitude(), p.rmc.longitude, 1e-9);
		assertEquals(legacyRmc.getSpeedOverGroundKt(), p.rmc.speedOverGroundKnots, 1e-9);
		assertEquals(legacyRmc.getTrackAngle(), p.rmc.courseOverGround, 1e-9);
		assertEquals(legacyRmc.getMagneticVariation(), p.rmc.magneticVariation, 1e-9);
		assertEquals("1994-03-23", String.format("%04d-%02d-%02d", p.rmc.year, p.rmc.month, p.rmc.day));
	}

	@Test
	public void testStreamParsing() throws Exception {
		final StringBuilder sb = new StringBuilder();
		sb.append(nmea("GNGGA,191448.00,5317.00284895,N,00858.95927440,W,1,28,0.6,29.7022,M,57.9853,M,,")).append("\r\n");
		sb.append("#SATSINFOA,92,GPS,FINE,2374,414906000,0,0,18,15;38,2,0*b0e2ff24\n"); // non-NMEA junk
		sb.append(nmea("GNRMC,191448.00,A,5317.00284895,N,00858.95927440,W,0.001,184.5,100725,2.9,W,A,C")).append("\n");
		sb.append("\n"); // blank line
		sb.append(nmea("GPZDA,160012.71,11,03,2004,-1,00")).append("\n"); // unknown type
		sb.append("$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*00\n"); // bad checksum
		sb.append(nmea("GPVTG,054.7,T,034.4,M,005.5,N,010.2,K,A")); // no trailing newline

		final long[] counts = new long[8];
		final FastNmeaStream.Stats stats = FastNmeaStream.parse(
				new ByteArrayInputStream(sb.toString().getBytes(StandardCharsets.US_ASCII)),
				(parser, type) -> counts[type]++);

		assertEquals(1, counts[FastParser.TYPE_GGA]);
		assertEquals(1, counts[FastParser.TYPE_RMC]);
		assertEquals(1, counts[FastParser.TYPE_VTG]);
		assertEquals(1, counts[FastParser.TYPE_UNKNOWN]);
		assertEquals(3, stats.sentencesParsed);
		assertEquals(1, stats.unknownSentences);
		assertEquals(1, stats.skippedLines);
		assertEquals(1, stats.checksumErrors);
		assertEquals(6, stats.linesRead);
	}
}

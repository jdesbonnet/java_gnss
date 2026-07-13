package ie.strix.gnss.nmea;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.zip.GZIPInputStream;

/**
 * High-throughput driver that feeds an {@link InputStream} of NMEA-0183 lines through a
 * {@link FastParser}.
 *
 * <p>Reads the stream in large chunks into a single reusable buffer, splits it into lines and
 * parses each sentence in place — no per-line {@code String}, no {@code BufferedReader}, no
 * charset decoding. After warm-up the whole pipeline is allocation free, which makes it suitable
 * for processing multi-gigabyte logs.</p>
 *
 * <p>Lines not starting with {@code '$'} (eg receiver debug output such as {@code #SATSINFOA})
 * are counted and skipped. Overlong lines (more than {@value #MAX_LINE} bytes without a newline)
 * are discarded rather than buffered indefinitely.</p>
 *
 * <p>Typical use:</p>
 * <pre>{@code
 * FastNmeaStream.Stats stats = FastNmeaStream.parse(new File("log.nmea.gz"), (parser, type) -> {
 *     if (type == FastParser.TYPE_GGA) {
 *         process(parser.gga.latitude, parser.gga.longitude);
 *     }
 * });
 * }</pre>
 *
 * @author Joe Desbonnet
 */
public final class FastNmeaStream {

	/** Receives parse results. The parser's holder objects are only valid during the callback. */
	@FunctionalInterface
	public interface Handler {
		/**
		 * Called for every checksum-valid sentence, including {@link FastParser#TYPE_UNKNOWN}
		 * ones (for which only the raw field accessors of the parser are meaningful).
		 */
		void onSentence(FastParser parser, int type);

		/** Called for lines that fail to parse. Default implementation ignores them. */
		default void onError(byte[] buf, int offset, int length, int errorCode) {
		}
	}

	/** Simple counters accumulated over one {@code parse()} run. */
	public static final class Stats {
		public long bytesRead;
		public long linesRead;
		/** Checksum-valid sentences of a recognized type. */
		public long sentencesParsed;
		/** Checksum-valid sentences of unrecognized type. */
		public long unknownSentences;
		/** Lines not starting with '$'. */
		public long skippedLines;
		public long syntaxErrors;
		public long checksumErrors;
		public long overlongLines;

		@Override
		public String toString() {
			return "bytesRead=" + bytesRead + " linesRead=" + linesRead
					+ " sentencesParsed=" + sentencesParsed + " unknownSentences=" + unknownSentences
					+ " skippedLines=" + skippedLines + " syntaxErrors=" + syntaxErrors
					+ " checksumErrors=" + checksumErrors + " overlongLines=" + overlongLines;
		}
	}

	private static final int INITIAL_BUFFER = 1 << 16;
	private static final int MAX_LINE = 1 << 20;

	private FastNmeaStream() {
	}

	/**
	 * Parse an NMEA log file, transparently decompressing if the name ends in {@code .gz}.
	 */
	public static Stats parse(final File file, final Handler handler) throws IOException {
		try (InputStream in = file.getName().endsWith(".gz")
				? new GZIPInputStream(new FileInputStream(file), INITIAL_BUFFER)
				: new FileInputStream(file)) {
			return parse(in, handler);
		}
	}

	/**
	 * Parse all NMEA sentences from the stream until EOF. The stream is not closed.
	 */
	public static Stats parse(final InputStream in, final Handler handler) throws IOException {
		final FastParser parser = new FastParser();
		final Stats stats = new Stats();
		byte[] buf = new byte[INITIAL_BUFFER];
		int dataEnd = 0;
		boolean discarding = false;

		while (true) {
			if (dataEnd == buf.length) {
				if (buf.length < MAX_LINE) {
					buf = Arrays.copyOf(buf, buf.length << 1);
				} else {
					// Pathological line with no newline in sight: drop it.
					discarding = true;
					dataEnd = 0;
					stats.overlongLines++;
				}
			}

			final int n = in.read(buf, dataEnd, buf.length - dataEnd);
			if (n < 0) {
				break;
			}
			stats.bytesRead += n;
			final int scanFrom = dataEnd;
			dataEnd += n;

			int lineStart = 0;
			for (int i = scanFrom; i < dataEnd; i++) {
				if (buf[i] == '\n') {
					if (discarding) {
						discarding = false;
					} else {
						processLine(buf, lineStart, i, parser, handler, stats);
					}
					lineStart = i + 1;
				}
			}

			if (discarding) {
				dataEnd = 0;
			} else if (lineStart > 0) {
				// Keep the partial tail line at the start of the buffer.
				System.arraycopy(buf, lineStart, buf, 0, dataEnd - lineStart);
				dataEnd -= lineStart;
			}
		}

		// Final line without trailing newline.
		if (!discarding && dataEnd > 0) {
			processLine(buf, 0, dataEnd, parser, handler, stats);
		}

		return stats;
	}

	private static void processLine(final byte[] buf, int start, int end,
			final FastParser parser, final Handler handler, final Stats stats) {

		while (end > start && (buf[end - 1] == '\r' || buf[end - 1] == ' ')) {
			end--;
		}
		if (start >= end) {
			return;
		}
		stats.linesRead++;

		if (buf[start] != '$') {
			stats.skippedLines++;
			return;
		}

		final int type = parser.parse(buf, start, end - start);
		if (type > 0) {
			stats.sentencesParsed++;
			handler.onSentence(parser, type);
		} else if (type == FastParser.TYPE_UNKNOWN) {
			stats.unknownSentences++;
			handler.onSentence(parser, type);
		} else {
			if (type == FastParser.ERROR_CHECKSUM) {
				stats.checksumErrors++;
			} else {
				stats.syntaxErrors++;
			}
			handler.onError(buf, start, end - start, type);
		}
	}
}

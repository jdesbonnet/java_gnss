package ie.strix.gnss.nmea;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Throughput benchmark: legacy {@link Sentence} parser vs {@link FastParser}.
 *
 * <p>Loads an NMEA log file, replicates it in memory to a workload of a few hundred megabytes,
 * then measures wall-clock throughput of both parsers reading from an in-memory stream (so disk
 * I/O is excluded). Not a rigorous JMH benchmark, but the difference is large enough that it
 * doesn't need to be.</p>
 *
 * <p>Run with:
 * <pre>
 * mvn -q test-compile
 * java -cp target/classes:target/test-classes ie.strix.gnss.nmea.FastParserBenchmark [file.nmea] [workloadMB]
 * </pre>
 * (the legacy parser additionally needs slf4j on the classpath; use
 * {@code mvn dependency:build-classpath} to obtain it)</p>
 */
public class FastParserBenchmark {

	public static void main(final String[] args) throws Exception {
		final Path file = Path.of(args.length > 0 ? args[0] : "gnss_2025-07-10T19_14_46Z.txt");
		final int workloadMB = args.length > 1 ? Integer.parseInt(args[1]) : 256;

		final byte[] sample = Files.readAllBytes(file);
		final int copies = Math.max(1, (workloadMB << 20) / sample.length);
		final byte[] data = new byte[sample.length * copies];
		for (int i = 0; i < copies; i++) {
			System.arraycopy(sample, 0, data, i * sample.length, sample.length);
		}
		System.out.printf("Input: %s (%.1f MB x %d copies = %.1f MB workload)%n",
				file, sample.length / 1e6, copies, data.length / 1e6);

		// Warm-up then measure, alternating to be fair to both.
		for (int i = 0; i < 2; i++) {
			runFast(data, "FastParser (warmup)");
			runLegacy(data, "Legacy     (warmup)");
		}
		for (int i = 0; i < 3; i++) {
			runFast(data, "FastParser");
			runLegacy(data, "Legacy    ");
		}
	}

	private static void runFast(final byte[] data, final String label) throws IOException {
		final long[] count = new long[1];
		final double[] latSum = new double[1]; // consume results so nothing is optimized away
		final long t0 = System.nanoTime();
		final FastNmeaStream.Stats stats = FastNmeaStream.parse(new ByteArrayInputStream(data),
				(parser, type) -> {
					count[0]++;
					if (type == FastParser.TYPE_GGA && !Double.isNaN(parser.gga.latitude)) {
						latSum[0] += parser.gga.latitude;
					}
				});
		report(label, data.length, stats.sentencesParsed, t0, latSum[0]);
	}

	private static void runLegacy(final byte[] data, final String label) throws IOException {
		long sentences = 0;
		double latSum = 0;
		final long t0 = System.nanoTime();
		final BufferedReader br = new BufferedReader(new InputStreamReader(
				new ByteArrayInputStream(data), StandardCharsets.US_ASCII));
		String line;
		while ((line = br.readLine()) != null) {
			if (line.isEmpty() || line.charAt(0) != '$') {
				continue;
			}
			try {
				final Sentence sentence = Sentence.valueOf(line);
				if (sentence == null || sentence instanceof UnknownSentence) {
					continue;
				}
				sentences++;
				if (sentence instanceof GGA) {
					final GGA gga = (GGA) sentence;
					if (gga.getLatitude() != null) {
						latSum += gga.getLatitude();
					}
				}
			} catch (ChecksumFailException | RuntimeException e) {
				// skip bad line
			}
		}
		report(label, data.length, sentences, t0, latSum);
	}

	private static void report(final String label, final long bytes, final long sentences,
			final long t0, final double sink) {
		final double seconds = (System.nanoTime() - t0) / 1e9;
		System.out.printf("%s: %.2f s, %6.1f MB/s, %,d sentences (%.1fk sentences/s) [sink=%.3f]%n",
				label, seconds, bytes / 1e6 / seconds, sentences, sentences / seconds / 1000.0, sink);
	}
}

# GNSS Java

GNSS Java is a Maven-based Java project for working with GNSS/NMEA data streams, including tools and supporting resources for parsing, testing, and visualizing satellite data.

## Building

```bash
mvn package
```

Requires Java 11 or later to run; builds with recent JDKs (tested with JDK 25).

## NMEA-0183 parsing

Two parsers are provided in `ie.strix.gnss.nmea`:

### Sentence (object-based)

`Sentence.valueOf()` returns a typed object (`GGA`, `RMC`, `GSA`, `GSV`, `GST`, `GLL`, `VTG`) per sentence. Convenient for interactive/live streams:

```java
Sentence sentence = Sentence.valueOf("$GPGGA,123519,4807.038,N,01131.000,E,1,08,0.9,545.4,M,46.9,M,,*47");
if (sentence instanceof GGA) {
    GGA gga = (GGA) sentence;
    System.out.println(gga.getLatitude() + " " + gga.getLongitude());
}
```

### FastParser (bulk processing)

`FastParser` is an allocation-free parser intended for processing very large (multi-gigabyte) NMEA logs. It parses directly from `byte[]` into reusable primitive-field holders — no per-sentence objects, no garbage after JIT warm-up. Field widths are not assumed fixed, so receivers with differing time precision (`hhmmss` through `hhmmss.ssssss`) and latitude/longitude decimal counts are all handled.

`FastNmeaStream` drives it over a file or stream (transparently decompressing `.gz`):

```java
FastNmeaStream.Stats stats = FastNmeaStream.parse(new File("log.nmea.gz"), (parser, type) -> {
    if (type == FastParser.TYPE_GGA) {
        process(parser.gga.latitude, parser.gga.longitude, parser.gga.timeMicros);
    }
});
System.out.println(stats);
```

On a real receiver log FastParser runs at roughly 200 MB/s (~1.5 million sentences/s) single-threaded, about 3.4× the throughput of the object-based parser. See `FastParserBenchmark` in the test sources to reproduce:

```bash
mvn test-compile
java -cp "target/classes:target/test-classes:$(mvn -q dependency:build-classpath -Dmdep.outputFile=/dev/stdout)" \
    ie.strix.gnss.nmea.FastParserBenchmark <logfile> [workloadMB]
```

Note: `FastParser` holder objects are overwritten on each parse and instances are not thread safe — use one parser per thread.

## Documentation

A documentation site is set up with MkDocs and published via GitHub Pages, including generated JavaDoc.

- Docs source lives in [`docs/`](docs/)
- Site config is in [`mkdocs.yml`](mkdocs.yml)
- GitHub Actions workflow is in [`.github/workflows/docs.yml`](.github/workflows/docs.yml)

### Build docs locally

Generate JavaDoc:

```bash
mvn javadoc:javadoc
```

Build the Markdown docs site:

```bash
pip install mkdocs mkdocs-material
mkdocs build
```

Then copy JavaDoc into the built site output:

```bash
mkdir -p site/apidocs
cp -R target/site/apidocs/* site/apidocs/
```

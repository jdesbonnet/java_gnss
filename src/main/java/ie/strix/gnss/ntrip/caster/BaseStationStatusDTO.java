package ie.strix.gnss.ntrip.caster;

import lombok.Value;

@Value
public class BaseStationStatusDTO {
	private String stationId;
	private long timestamp;
	private int battery;
	private int temperature;
	/** GSV sentences only, separated by CR LF. Kept for older station software. */
	private String gsvSentences;
	/**
	 * Any NMEA sentences (GGA, RMC, GSA, GSV, GST, VTG...), separated by CR LF.
	 * Optional: null when the station only sends {@link #gsvSentences}.
	 */
	private String nmeaSentences;
}

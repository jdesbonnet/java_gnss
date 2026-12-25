package ie.strix.gnss.ntrip.caster;

import java.io.IOException;
import java.nio.charset.StandardCharsets;

import com.google.gson.Gson;
import com.google.gson.JsonParseException;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;

import lombok.extern.slf4j.Slf4j;

/**
 * Handlers non-NTRIP (regular HTTP) requests.
 *
 */

@Slf4j
class PostStatusHandler implements HttpHandler {
	/**
	 * 
	 */
	private final NtripCaster ntripCaster;

	/**
	 * @param ntripCaster
	 */
	PostStatusHandler(NtripCaster ntripCaster) {
		this.ntripCaster = ntripCaster;
	}

	@Override
	public void handle(HttpExchange exchange) throws IOException {

		String method = exchange.getRequestMethod();

		log.info("received request on HTTP port: {} {}", method, exchange.getRequestURI());

		try {
			// Only a POST is a status update from a station
			if (!"POST".equalsIgnoreCase(method)) {
				exchange.getResponseHeaders().add("Allow", "POST");
				exchange.sendResponseHeaders(405, -1);
				return;
			}

			String json = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
			log.info("status={}", json);

			BaseStationStatusDTO stationUpdate;
			try {
				stationUpdate = new Gson().fromJson(json, BaseStationStatusDTO.class);
			} catch (JsonParseException e) {
				log.warn("rejecting status update: body is not valid JSON");
				exchange.sendResponseHeaders(400, -1);
				return;
			}
			if (stationUpdate == null || stationUpdate.getStationId() == null) {
				log.warn("rejecting status update: no stationId");
				exchange.sendResponseHeaders(400, -1);
				return;
			}

			// Find the base station and attach the update to it.
			BaseStation station = this.ntripCaster.stations.get(stationUpdate.getStationId());
			if (station == null) {
				log.warn("rejecting status update: unknown station {}", stationUpdate.getStationId());
				exchange.sendResponseHeaders(404, -1);
				return;
			}
			station.addUpdate(stationUpdate);
			exchange.sendResponseHeaders(204, -1);
		} finally {
			exchange.close();
		}
	}

}

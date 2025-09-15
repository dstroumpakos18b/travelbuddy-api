// src/server.js
import express from "express";
import cors from "cors";
import fetch from "node-fetch";
import "dotenv/config";

const app = express();
app.use(cors());
app.use(express.json());

// simple logger
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
  next();
});

const BASE = "https://test.api.amadeus.com";
let AMADEUS_TOKEN = null;
let AMADEUS_EXP = 0;

async function getToken() {
  const now = Date.now();
  if (AMADEUS_TOKEN && AMADEUS_EXP > now + 30_000) return AMADEUS_TOKEN;

  const r = await fetch(`${BASE}/v1/security/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: process.env.AMADEUS_API_KEY,
      client_secret: process.env.AMADEUS_API_SECRET,
    }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error_description || "amadeus_auth_failed");

  AMADEUS_TOKEN = j.access_token;
  AMADEUS_EXP = Date.now() + (j.expires_in ?? 1800) * 1000;
  return AMADEUS_TOKEN;
}

function isoDurToMin(iso = "PT0M") {
  const m = /PT(?:(\d+)H)?(?:(\d+)M)?/.exec(iso) || [];
  return (Number(m[1] || 0) * 60) + Number(m[2] || 0);
}
function nightsBetween(a, b) {
  if (!a || !b) return 1;
  return Math.max(1, Math.round((+new Date(b) - +new Date(a)) / 86400000));
}

/* ===== /api/flights — v2 Flight Offers (round-trip) ===== */
app.get("/api/flights", async (req, res) => {
  try {
    const { origin, destination, departDate, returnDate, adults = "1" } = req.query;

    const token = await getToken();
    const url = `${BASE}/v2/shopping/flight-offers`;

    const body = {
      currencyCode: "EUR",
      originDestinations: [
        {
          id: "1",
          originLocationCode: String(origin || "").toUpperCase(),
          destinationLocationCode: String(destination || "").toUpperCase(),
          departureDateTimeRange: { date: String(departDate) }
        },
        {
          id: "2",
          originLocationCode: String(destination || "").toUpperCase(),
          destinationLocationCode: String(origin || "").toUpperCase(),
          departureDateTimeRange: { date: String(returnDate) }
        }
      ],
      travelers: Array.from({ length: Number(adults) || 1 }, (_, i) => ({
        id: String(i + 1),
        travelerType: "ADULT"
      })),
      sources: ["GDS"],
      searchCriteria: { maxFlightOffers: 6 }
    };

    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const j = await r.json();
    if (!r.ok) return res.status(r.status).json(j);

    const flights = (j?.data ?? []).map((fo) => {
      const price = Math.round(Number(fo?.price?.grandTotal || fo?.price?.total || 0));
      const it = fo?.itineraries?.[0] || {};
      const segs = Array.isArray(it.segments) ? it.segments : [];
      const stops = Math.max(0, segs.length - 1);
      const durationMinutes = isoDurToMin(it.duration);
      const airline = fo?.validatingAirlineCodes?.[0] || segs?.[0]?.carrierCode || "Airline";

      return {
        provider: "airline",
        airline,
        price,
        currency: "EUR",
        segments: segs.map((s) => ({
          from: s.departure.iataCode,
          to: s.arrival.iataCode,
          depart: s.departure.at,
          arrive: s.arrival.at,
          carrier: s.carrierCode,
        })),
        stops,
        durationMinutes,
        baggage: { carryOn: true, checkedKg: 0, pieces: 0 },
        extras: [],
      };
    });

    res.json(flights);
  } catch (e) {
    res.status(500).json({ error: true, message: e?.message || "flights_failed" });
  }
});

/* ===== /api/hotels — try v2 by city; fallback to v3 by hotelIds ===== */
app.get("/api/hotels", async (req, res) => {
  try {
    const { destination, checkIn, checkOut, adults = "2" } = req.query;
    const token = await getToken();

    // resolve city IATA (MAD, LON, etc.)
    const locR = await fetch(
      `${BASE}/v1/reference-data/locations?subType=CITY&keyword=${encodeURIComponent(
        String(destination || "")
      )}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const locJ = await locR.json();
    const city = locJ?.data?.[0];
    if (!city?.iataCode) return res.json([]);

    // ---- 1) v2: city-based offers
    const v2 = new URL(`${BASE}/v2/shopping/hotel-offers`);
    v2.searchParams.set("cityCode", city.iataCode);
    v2.searchParams.set("checkInDate", String(checkIn));
    v2.searchParams.set("checkOutDate", String(checkOut));
    v2.searchParams.set("adults", String(adults));
    v2.searchParams.set("currency", "EUR");
    v2.searchParams.set("roomQuantity", "1");

    let r = await fetch(v2, { headers: { Authorization: `Bearer ${token}` } });
    let j = await r.json();
    let data = Array.isArray(j?.data) ? j.data : [];

    // ---- 2) Fallback to v3 if v2 failed or empty
    if (!r.ok || data.length === 0) {
      // 2a: list hotels by city to get hotelIds
      const byCity = new URL(
        `${BASE}/v1/reference-data/locations/hotels/by-city`
      );
      byCity.searchParams.set("cityCode", city.iataCode);
      const hR = await fetch(byCity, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const hJ = await hR.json();
      const hotelIds = (hJ?.data || []).map((h) => h.hotelId).slice(0, 20);
      if (hotelIds.length === 0) return res.json([]);

      // 2b: v3 offers by hotelIds
      const v3 = new URL(`${BASE}/v3/shopping/hotel-offers`);
      v3.searchParams.set("hotelIds", hotelIds.join(","));
      v3.searchParams.set("checkInDate", String(checkIn));
      v3.searchParams.set("checkOutDate", String(checkOut));
      v3.searchParams.set("adults", String(adults));
      v3.searchParams.set("currency", "EUR");

      r = await fetch(v3, { headers: { Authorization: `Bearer ${token}` } });
      j = await r.json();
      if (!r.ok) return res.status(r.status).json(j);
      data = Array.isArray(j?.data) ? j.data : [];
    }

    // Normalize both v2/v3 shapes to your app’s format
    const hotels = data.slice(0, 10).map((d) => {
      // v2: { hotel, offers:[{price,…, checkInDate, checkOutDate}] }
      // v3: same idea but slightly richer
      const o = d.offers?.[0];
      const base = Number(
        o?.price?.variations?.average?.base || o?.price?.base || o?.price?.total || 70
      );
      const nights = Math.max(
        1,
        Math.round(
          (+new Date(o?.checkOutDate || checkOut) -
            +new Date(o?.checkInDate || checkIn)) / 86400000
        )
      );

      return {
        id: d.hotel?.hotelId,
        name: d.hotel?.name,
        stars: Number.isFinite(Number(d.hotel?.rating)) ? Number(d.hotel?.rating) : undefined,
        rating: Math.max(3.8, Math.min(5, Number(d.hotel?.rating) || 4.2)),
        board: o?.boardType || "RO",
        refundable: !!o?.policies?.cancellation,
        pricePerNight: Math.round(base),
        nights,
        area: d.hotel?.address?.cityName,
        amenities: (d.hotel?.amenities || []).slice(0, 4),
      };
    });

    return res.json(hotels);
  } catch (e) {
    return res.status(500).json({ error: true, message: e?.message || "hotels_failed" });
  }
});


/* ===== /api/locations — airport/city autocomplete ===== */
app.get("/api/locations", async (req, res) => {
  try {
    const q = String(req.query.q || "").trim();
    if (!q || q.length < 2) return res.json([]);
    const token = await getToken();

    const url = new URL(`${BASE}/v1/reference-data/locations`);
    url.searchParams.set("subType", "CITY,AIRPORT");
    url.searchParams.set("keyword", q);
    url.searchParams.set("page[limit]", "25");

    const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const j = await r.json();
    if (!r.ok) return res.status(r.status).json(j);

    const out = (j?.data ?? []).map((d) => ({
      type: d.subType,
      iataCode: d.iataCode || d.address?.cityCode || "",
      name: d.name,
      cityName: d.address?.cityName || d.name,
      countryCode: d.address?.countryCode,
      countryName: d.address?.countryName,
    }));

    const seen = new Set();
    const unique = out.filter((x) => {
      const k = `${x.iataCode}-${x.type}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

    res.json(unique);
  } catch (e) {
    res.status(500).json({ error: true, message: e?.message || "locations_failed" });
  }
});

/* ===== health ===== */
app.get("/health", (_req, res) => res.json({ ok: true, time: new Date().toISOString() }));

const port = process.env.PORT || 8787;
app.listen(port, () => console.log(`API running on http://localhost:${port}`));

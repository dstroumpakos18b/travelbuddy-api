// test-api.mjs  — run with:  node test-api.mjs
const BASE = "http://192.168.0.151:8787"; // ← your proxy

async function json(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} -> ${JSON.stringify(j)}`);
  return j;
}

function isArray(x) { return Array.isArray(x); }

async function testFlights() {
  const url = `${BASE}/api/flights?origin=ATH&destination=MAD&departDate=2025-11-13&returnDate=2025-11-22&adults=2`;
  const data = await json(url);
  if (!isArray(data)) throw new Error("flights: response is not array");
  console.log(`✓ flights ok — ${data.length} offers`);
  if (data[0]) {
    const f = data[0];
    console.log("  sample:", {
      airline: f.airline,
      price: f.price,
      stops: f.stops,
      durationMinutes: f.durationMinutes
    });
  }
}

async function testHotels() {
  const url = `${BASE}/api/hotels?destination=MAD&checkIn=2025-11-13&checkOut=2025-11-22&adults=2`;
  const data = await json(url);
  if (!isArray(data)) throw new Error("hotels: response is not array");
  console.log(`✓ hotels ok — ${data.length} results`);
  if (data[0]) {
    const h = data[0];
    console.log("  sample:", {
      name: h.name,
      pricePerNight: h.pricePerNight,
      nights: h.nights,
      refundable: h.refundable
    });
  }
}

async function testLocations() {
  const url = `${BASE}/api/locations?q=madrid`;
  const data = await json(url);
  if (!isArray(data)) throw new Error("locations: response is not array");
  console.log(`✓ locations ok — ${data.length} matches`);
  if (data[0]) {
    const l = data[0];
    console.log("  sample:", {
      type: l.type,
      iataCode: l.iataCode,
      name: l.name,
      country: l.countryName || l.countryCode
    });
  }
}

async function run() {
  try {
    await testFlights();
    await testHotels();
    await testLocations();
    console.log("✅ All API tests passed.");
  } catch (e) {
    console.error("❌ Test failed:", e.message);
    process.exit(1);
  }
}

run();

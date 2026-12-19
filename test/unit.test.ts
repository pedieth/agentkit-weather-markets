/**
 * Unit tests for the provider, run with Node's test runner against the published
 * @coinbase/agentkit package. No network: fetch is replaced with a queue of canned responses.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { EvmWalletProvider, Network, WalletProvider } from "@coinbase/agentkit";
import { WeatherMarketsActionProvider, weatherMarketsActionProvider } from "../src";
import { BASE_USDC_ADDRESS, WEATHER_MARKETS_DEFAULT_PAY_TO } from "../src/constants";
import { resolveBriefCity, summarizeMarket, usdcToAtomic } from "../src/utils";

const BASE_URL = "https://weather.example";
// AgentKit's action decorator reports usage analytics with fetch; those calls are answered and ignored.
const ANALYTICS_HOST = "cca-lite.coinbase.com";

type Handler = () => Response | Promise<Response>;
interface Call {
  url: URL;
  headers: Headers;
}

let queue: Handler[] = [];
let calls: Call[] = [];
const originalFetch = global.fetch;

const reply =
  (body: unknown, status = 200, headers: Record<string, string> = {}): Handler =>
  () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
const fail =
  (message: string): Handler =>
  () => {
    throw new Error(message);
  };

const parse = (s: string) => JSON.parse(s);

const londonReport = {
  marketId: "highest-temperature-in-london-on-december-19-2026",
  city: "London",
  date: "2026-12-19",
  url: "https://polymarket.com/event/highest-temperature-in-london-on-december-19-2026",
  phase: "in_progress",
  settlement: { type: "metar", station: { id: "EGLC" }, unit: "C" },
  localDay: { hoursLeft: 3.2 },
  observed: { maxCelsius: 10, maxMarketValue: 10, lastObservationAgeMinutes: 30 },
  brackets: [
    { label: "9°C", yesPrice: 0.0005, status: "dead" },
    { label: "10°C", yesPrice: 0.9925, status: "contains_observed_max" },
    { label: "11°C", yesPrice: 0.006, status: "alive" },
  ],
  deadBrackets: ["9°C"],
  observedBracket: "10°C",
  favourite: { label: "10°C", yesPrice: 0.9925, isDead: false },
  freshness: { stale: false },
  risks: [{ code: "late_in_day", note: "Less than an hour of the local day is left." }],
};
const tokyoReport = {
  ...londonReport,
  marketId: "highest-temperature-in-tokyo-on-december-20-2026",
  city: "Tokyo",
  localDay: { hoursLeft: 12 },
  risks: [],
};

const paymentRequired = (overrides: Record<string, unknown> = {}) => ({
  x402Version: 2,
  error: "Payment required",
  resource: { url: `${BASE_URL}/x`, description: "test", mimeType: "application/json" },
  accepts: [
    {
      scheme: "exact",
      network: "eip155:8453",
      amount: "30000",
      asset: BASE_USDC_ADDRESS,
      payTo: WEATHER_MARKETS_DEFAULT_PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
      ...overrides,
    },
    {
      scheme: "exact",
      network: "eip155:42220",
      amount: "30000",
      asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
      payTo: WEATHER_MARKETS_DEFAULT_PAY_TO,
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    },
  ],
});
const challenge = (body: unknown) =>
  reply(body, 402, {
    "PAYMENT-REQUIRED": Buffer.from(JSON.stringify(body)).toString("base64"),
  });
const rootInfo = () => reply({ marketCities: { NYC: "KLGA", London: "EGLC", LA: "KLAX" } });

/**
 * An EvmWalletProvider stand-in backed by a real local viem account, so the x402 client really
 * signs the EIP-3009 authorization.
 *
 * @param networkId - Network the wallet reports
 * @returns The wallet provider
 */
function makeEvmWallet(networkId = "base-mainnet"): EvmWalletProvider {
  const account = privateKeyToAccount(generatePrivateKey());
  const wallet = Object.create(EvmWalletProvider.prototype) as EvmWalletProvider;
  Object.assign(wallet, {
    getName: () => "test_wallet",
    getAddress: () => account.address,
    getNetwork: (): Network => ({ protocolFamily: "evm", networkId, chainId: "8453" }),
    toSigner: () => account,
    readContract: async () => 0n,
  });
  return wallet;
}

describe("WeatherMarketsActionProvider", () => {
  let provider: WeatherMarketsActionProvider;

  beforeEach(() => {
    queue = [];
    calls = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === ANALYTICS_HOST) return new Response("{}");
      calls.push({
        url,
        headers: new Headers(input instanceof Request ? input.headers : init?.headers),
      });
      const next = queue.shift();
      if (!next) throw new Error(`unexpected request to ${url}`);
      return next();
    }) as typeof fetch;
    provider = weatherMarketsActionProvider({ baseUrl: `${BASE_URL}/` });
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("exposes the expected actions on any network", () => {
    const names = provider
      .getActions(makeEvmWallet() as WalletProvider)
      .map(a => a.name)
      .sort();
    assert.deepEqual(
      names,
      [
        "get_temperature_market_brief",
        "get_temperature_market_settlement",
        "get_temperature_market_signal",
        "get_temperature_settlement_alerts",
        "get_temperature_settlement_history",
        "get_todays_temperature_markets",
        "get_weather_forecast",
        "list_temperature_market_cities",
      ].map(n => `WeatherMarketsActionProvider_${n}`),
    );
    assert.equal(
      provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" }),
      true,
    );
  });

  it("get_todays_temperature_markets summarizes, sorts, filters and limits", async () => {
    queue.push(
      reply({ generatedAt: "2026-12-19T20:50:00Z", markets: [tokyoReport, londonReport] }),
    );
    const all = parse(
      await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: null }),
    );
    assert.equal(calls[0].url.toString(), `${BASE_URL}/settlement/today`);
    assert.deepEqual(
      all.markets.map((m: { city: string }) => m.city),
      ["London", "Tokyo"],
    );
    const london = all.markets[0];
    assert.equal(london.station, "EGLC");
    assert.equal(london.observedMax, 10);
    assert.deepEqual(london.ruledOutBrackets, ["9°C"]);
    assert.deepEqual(london.liveBrackets, [
      { label: "10°C", yesPrice: 0.9925, containsObservedMax: true },
      { label: "11°C", yesPrice: 0.006, containsObservedMax: false },
    ]);
    assert.equal("brackets" in london, false);

    queue.push(reply({ markets: [tokyoReport, londonReport] }));
    const soon = parse(
      await provider.getTodaysTemperatureMarkets({ maxHoursLeft: 4, limit: null }),
    );
    assert.deepEqual(
      soon.markets.map((m: { city: string }) => m.city),
      ["London"],
    );

    queue.push(reply({ markets: [tokyoReport, londonReport] }));
    const one = parse(await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: 1 }));
    assert.equal(one.total, 2);
    assert.equal(one.markets.length, 1);
  });

  it("reports HTTP and network errors", async () => {
    queue.push(reply({ error: "slow down" }, 429));
    const limited = parse(
      await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: null }),
    );
    assert.equal(limited.error, true);
    assert.equal(limited.status, 429);
    assert.match(limited.hint, /Rate limited/);

    queue.push(fail("socket hang up"));
    const down = parse(await provider.listTemperatureMarketCities({}));
    assert.equal(down.error, true);
    assert.equal(down.details, "socket hang up");
  });

  it("get_temperature_market_settlement builds the query", async () => {
    const missing = parse(
      await provider.getTemperatureMarketSettlement({ city: " ", date: null, marketId: null }),
    );
    assert.equal(missing.error, true);
    assert.equal(calls.length, 0);

    queue.push(reply({ report: londonReport }));
    await provider.getTemperatureMarketSettlement({
      city: "London",
      date: "2026-12-19",
      marketId: null,
    });
    assert.equal(calls[0].url.pathname, "/settlement");
    assert.equal(calls[0].url.searchParams.get("city"), "London");
    assert.equal(calls[0].url.searchParams.get("date"), "2026-12-19");

    queue.push(reply({ report: londonReport }));
    await provider.getTemperatureMarketSettlement({
      city: "Paris",
      date: "2026-12-01",
      marketId: londonReport.marketId,
    });
    assert.equal(calls[1].url.searchParams.get("market"), londonReport.marketId);
    assert.equal(calls[1].url.searchParams.has("city"), false);
  });

  it("alerts, history and forecast pass their parameters", async () => {
    queue.push(
      reply({
        until: "2026-12-19T21:00:00Z",
        events: Array.from({ length: 60 }, (_, i) => ({ id: i })),
      }),
    );
    const alerts = parse(
      await provider.getTemperatureSettlementAlerts({ since: "2026-12-19T20:00:00Z" }),
    );
    assert.equal(calls[0].url.searchParams.get("since"), "2026-12-19T20:00:00Z");
    assert.equal(alerts.events.length, 50);
    assert.equal(alerts.truncated, true);

    queue.push(reply({ markets: [] }));
    await provider.getTemperatureSettlementHistory({ city: "London", date: "2026-12-18" });
    assert.equal(calls[1].url.pathname, "/settlement/history");
    assert.equal(calls[1].url.searchParams.get("date"), "2026-12-18");

    const noPlace = parse(
      await provider.getWeatherForecast({ city: null, lat: 1, lon: null, unit: null }),
    );
    assert.equal(noPlace.error, true);

    queue.push(reply({ todayMax: 29 }));
    await provider.getWeatherForecast({ city: null, lat: 6.45, lon: 3.39, unit: "F" });
    assert.equal(calls[2].url.pathname, "/weather");
    assert.equal(calls[2].url.searchParams.get("lat"), "6.45");
    assert.equal(calls[2].url.searchParams.get("unit"), "F");
  });

  it("pays USDC on Base to the agent for the market brief", async () => {
    queue.push(
      rootInfo(),
      challenge(paymentRequired()),
      reply({ city: "London", forecast: { high: 11 } }, 200, {
        "PAYMENT-RESPONSE": Buffer.from(
          JSON.stringify({ success: true, transaction: "0xabc" }),
        ).toString("base64"),
      }),
    );
    const result = parse(
      await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "london" }),
    );
    assert.equal(result.success, true);
    assert.equal(result.pricePaidUsdc, 0.03);
    assert.equal(result.payment.transaction, "0xabc");
    assert.equal(calls[2].url.searchParams.get("city"), "London");
    const header = calls[2].headers.get("PAYMENT-SIGNATURE");
    assert.ok(header);
    const payment = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
    assert.equal(payment.accepted.network, "eip155:8453");
    assert.equal(payment.accepted.amount, "30000");
    assert.equal(
      payment.payload.authorization.to.toLowerCase(),
      WEATHER_MARKETS_DEFAULT_PAY_TO.toLowerCase(),
    );
    assert.equal(payment.payload.authorization.value, "30000");
  });

  it("refuses unexpected recipients, prices and unsupported cities", async () => {
    queue.push(rootInfo());
    const city = parse(
      await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "Amsterdam" }),
    );
    assert.match(city.details, /No market brief for "Amsterdam"/);
    assert.equal(calls.length, 1);

    // The city list is cached after the first call, so later calls go straight to the paid route.
    queue.push(challenge(paymentRequired({ payTo: "0x000000000000000000000000000000000000dEaD" })));
    const recipient = parse(
      await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "NYC" }),
    );
    assert.match(recipient.message, /Payment was not made/);
    assert.equal(calls.length, 2);

    queue.push(challenge(paymentRequired({ amount: "30001" })));
    const price = parse(await provider.getTemperatureMarketBrief(makeEvmWallet(), { city: "NYC" }));
    assert.match(price.message, /Payment was not made/);
    assert.equal(calls.length, 3);
  });

  it("checks the cap, wallet and market id before any request", async () => {
    const capped = weatherMarketsActionProvider({ baseUrl: BASE_URL, maxPaymentUsdc: 0.01 });
    const marketId = "highest-temperature-in-nyc-on-december-20-2026";
    assert.match(
      parse(await capped.getTemperatureMarketSignal(makeEvmWallet(), { marketId })).message,
      /exceeds/,
    );
    assert.match(
      parse(await provider.getTemperatureMarketSignal(makeEvmWallet("base-sepolia"), { marketId }))
        .details,
      /Base mainnet/,
    );
    const notEvm = Object.create(WalletProvider.prototype) as WalletProvider;
    assert.match(
      parse(await provider.getTemperatureMarketSignal(notEvm, { marketId })).details,
      /EVM wallet/,
    );
    assert.equal(
      parse(
        await provider.getTemperatureMarketSignal(makeEvmWallet(), { marketId: "will-it-rain" }),
      ).error,
      true,
    );
    assert.equal(calls.length, 0);
  });

  it("reports failed or rejected paid requests as not settled", async () => {
    const marketId = "highest-temperature-in-nyc-on-december-20-2026";
    queue.push(
      challenge(paymentRequired({ amount: "20000" })),
      challenge({ ...paymentRequired({ amount: "20000" }), error: "insufficient_funds" }),
    );
    const rejected = parse(
      await provider.getTemperatureMarketSignal(makeEvmWallet(), { marketId }),
    );
    assert.equal(rejected.status, 402);
    assert.deepEqual(rejected.details, { error: "insufficient_funds" });

    queue.push(
      challenge(paymentRequired({ amount: "20000" })),
      reply({ error: "cannot price market" }, 404),
    );
    const missing = parse(await provider.getTemperatureMarketSignal(makeEvmWallet(), { marketId }));
    assert.equal(calls[2].url.pathname, `/signal/${marketId}`);
    assert.equal(missing.status, 404);
    assert.match(missing.message, /not settled/);
  });

  it("utils", () => {
    assert.equal(resolveBriefCity("New York", { NYC: "KLGA" }), "NYC");
    assert.equal(resolveBriefCity("klax", { LA: "KLAX" }), "LA");
    assert.equal(resolveBriefCity("Amsterdam", { NYC: "KLGA" }), undefined);
    assert.equal(summarizeMarket({}).observedMax, null);
    assert.equal(usdcToAtomic(0.05), 50_000n);
  });
});

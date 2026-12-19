/**
 * Read-only checks against the live x402 Weather Agent API. Free routes only: the paid routes are
 * requested without a payment to check that their 402 challenge still matches what the provider
 * accepts (USDC on Base, expected recipient, listed price). Nothing is signed or paid.
 *
 * Run with `npm run test:live`. Set WEATHER_MARKETS_BASE_URL to test another deployment.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { weatherMarketsActionProvider } from "../src";
import {
  BASE_MAINNET_CAIP2,
  BASE_USDC_ADDRESS,
  PAID_ROUTE_PRICES,
  WEATHER_MARKETS_DEFAULT_BASE_URL,
  WEATHER_MARKETS_DEFAULT_PAY_TO,
} from "../src/constants";

const baseUrl = process.env.WEATHER_MARKETS_BASE_URL ?? WEATHER_MARKETS_DEFAULT_BASE_URL;
const provider = weatherMarketsActionProvider({ baseUrl });
const parse = (s: string) => JSON.parse(s);

describe("live API (read-only)", { timeout: 180_000 }, () => {
  it("lists today's markets with settlement facts", async () => {
    const r = parse(await provider.getTodaysTemperatureMarkets({ maxHoursLeft: null, limit: 5 }));
    assert.equal(r.success, true, JSON.stringify(r));
    assert.ok(r.total > 0, "expected at least one active market");
    const m = r.markets[0];
    assert.match(m.marketId, /^highest-temperature-in-/);
    assert.ok(m.station, "station");
    assert.ok(Array.isArray(m.ruledOutBrackets));
    assert.ok(Array.isArray(m.liveBrackets));
  });

  it("gets one market's settlement report and lists cities", async () => {
    const cities = parse(await provider.listTemperatureMarketCities({}));
    assert.equal(cities.success, true, JSON.stringify(cities));
    assert.ok(cities.count > 0);
    const city = cities.cities[0].city as string;
    const s = parse(
      await provider.getTemperatureMarketSettlement({ city, date: null, marketId: null }),
    );
    assert.equal(s.success, true, JSON.stringify(s).slice(0, 500));
    assert.ok(s.report.settlement.rules, "rules");
    assert.ok(Array.isArray(s.report.brackets));
  });

  it("answers an unknown city with a clear error", async () => {
    const r = parse(
      await provider.getTemperatureMarketSettlement({
        city: "Nowhereville",
        date: null,
        marketId: null,
      }),
    );
    assert.equal(r.error, true);
    assert.equal(r.status, 404);
  });

  it("gets alerts, history and a forecast", async () => {
    const alerts = parse(await provider.getTemperatureSettlementAlerts({ since: null }));
    assert.equal(alerts.success, true, JSON.stringify(alerts).slice(0, 500));
    assert.ok(Array.isArray(alerts.events));
    const history = parse(
      await provider.getTemperatureSettlementHistory({ city: null, date: null }),
    );
    assert.equal(history.success, true, JSON.stringify(history).slice(0, 500));
    const wx = parse(
      await provider.getWeatherForecast({ city: "Lagos", lat: null, lon: null, unit: null }),
    );
    assert.equal(wx.success, true, JSON.stringify(wx).slice(0, 500));
    assert.equal(typeof wx.todayMax, "number");
  });

  const paidRoutes: [string, () => Promise<string>, bigint][] = [
    ["market brief", async () => "/market-brief?city=NYC", PAID_ROUTE_PRICES.marketBrief],
    [
      "signal",
      async () => {
        // Today's NYC market id, read from the free settlement route.
        const r = await fetch(`${baseUrl}/settlement?city=NYC`, {
          headers: { Accept: "application/json" },
        });
        const body = (await r.json()) as { report?: { marketId?: string } };
        assert.ok(body.report?.marketId, "NYC market id");
        return `/signal/${body.report.marketId}`;
      },
      PAID_ROUTE_PRICES.signal,
    ],
  ];
  for (const [name, route, price] of paidRoutes) {
    it(`the paid ${name} route asks for a payment the provider accepts (no payment made)`, async () => {
      const res = await fetch(baseUrl + (await route()), {
        headers: { Accept: "application/json" },
      });
      assert.equal(res.status, 402);
      const header = res.headers.get("payment-required");
      assert.ok(header, "payment-required header");
      const challenge = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
      const base = challenge.accepts.find(
        (a: { network: string }) => a.network === BASE_MAINNET_CAIP2,
      );
      assert.ok(base, "a Base payment option");
      assert.equal(base.scheme, "exact");
      assert.equal(base.asset.toLowerCase(), BASE_USDC_ADDRESS.toLowerCase());
      assert.equal(base.payTo.toLowerCase(), WEATHER_MARKETS_DEFAULT_PAY_TO.toLowerCase());
      assert.equal(BigInt(base.amount), price);
    });
  }
});

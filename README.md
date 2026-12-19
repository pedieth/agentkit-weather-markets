# agentkit-weather-markets

A [Coinbase AgentKit](https://github.com/coinbase/agentkit) action provider for Polymarket's daily "Highest temperature in <city>" markets, backed by the [x402 Weather Agent](https://x402-weather-agent.onrender.com) API ([source](https://github.com/pedieth/x402-weather-agent)).

These markets settle on one weather station each (an airport METAR station, or the Hong Kong Observatory), so part of the answer is already known during the day: the station's maximum so far rules out every bracket below it. The free actions give an agent those settlement facts directly, read from the station the market's rules name. Two optional paid actions are paid per request over [x402](https://www.x402.org/) in USDC on Base.

## Install

```bash
npm install agentkit-weather-markets @coinbase/agentkit
```

Or straight from GitHub:

```bash
npm install github:pedieth/agentkit-weather-markets
```

## Use

```typescript
import { AgentKit } from "@coinbase/agentkit";
import { weatherMarketsActionProvider } from "agentkit-weather-markets";

const agentkit = await AgentKit.from({
  walletProvider, // any AgentKit wallet provider; paid actions need an EVM wallet on base-mainnet
  actionProviders: [weatherMarketsActionProvider()],
});
```

Then hand the actions to your framework as usual, for example `getLangChainTools(agentkit)` from `@coinbase/agentkit-langchain` or `getVercelAITools(agentkit)` from `@coinbase/agentkit-vercel-ai-sdk`.

The free actions need no funds and work with a wallet on any network.

## Actions

Free:

| Action | What it returns |
| --- | --- |
| `get_todays_temperature_markets` | Today's markets (about 50 cities), compact: station, hours left in the local day, observed max so far, ruled-out brackets, live brackets with YES prices, favourite, staleness, risks. Sorted by hours left; optional `maxHoursLeft` and `limit` (default 20). |
| `get_temperature_market_settlement` | One market in full, by city, station ICAO id or Polymarket event slug: station rules (which reports count, rounding), resolution source, every bracket with price, bid/ask and status. |
| `list_temperature_market_cities` | Every city with an active market, with station, unit, timezone and listed dates. |
| `get_temperature_settlement_alerts` | Brackets newly ruled out, maxes near a rounding boundary, stale stations, markets in their last hour, since a time. Poll by passing the previous `until` as `since`. |
| `get_temperature_settlement_history` | Resolved markets: winning bracket, the station's observed max, and whether they agree. |
| `get_weather_forecast` | Two-day forecast for any city or lat/lon (MET Norway data). |

Paid (USDC on Base mainnet via x402):

| Action | Price | What it returns |
| --- | --- | --- |
| `get_temperature_market_brief` | $0.03 | Forecast at the settlement station's exact location, combined with the market's brackets and the observations so far. NYC, Chicago, Miami, Houston, LA, SF, Denver, Seattle, Atlanta, London, Toronto, Paris, Tokyo, Istanbul. |
| `get_temperature_market_signal` | $0.02 | The service's model probability per bracket next to the market's implied probability, for one market in those cities. |

A note on the signal: it is experimental. On the service's public [scoreboard](https://x402-weather-agent.onrender.com/scoreboard), market prices have so far been more accurate (lower Brier score) than the model. The settlement facts are the stronger information, and the action's description tells the LLM so.

## Payments and safety

- Paid actions only run with an EVM wallet provider on `base-mainnet`; otherwise they return an error without making a request.
- A payment is signed only for USDC on Base (`eip155:8453`, scheme `exact`), to the configured recipient, for no more than the action's listed price and `maxPaymentUsdc`. Any other payment requirement is refused.
- Under x402 a payment is settled only when the service returns the data; failed requests are not charged.
- Paid requests do not follow redirects.
- The market brief checks the city against the service's list before paying.

## Configuration

```typescript
weatherMarketsActionProvider({
  baseUrl: "https://x402-weather-agent.onrender.com", // or WEATHER_MARKETS_BASE_URL
  maxPaymentUsdc: 0.05, // per-payment cap in USDC, or WEATHER_MARKETS_MAX_PAYMENT_USDC
  payTo: "0x604052C4C5E1b179B24F470aC9eBdFcC2E8ADc51", // the only recipient paid actions will pay
});
```

All options are optional. Set `maxPaymentUsdc: 0` to keep the agent on the free actions only.

## Not using AgentKit?

The same data is available over MCP at `https://x402-weather-agent.onrender.com/mcp` and as plain HTTP routes listed at `https://x402-weather-agent.onrender.com/`.

## Development

```bash
npm install
npm test          # unit tests, no network
npm run test:live # read-only checks against the live API (free routes, plus the paid routes' 402 challenge; nothing is paid)
npm run build
```

Troubleshooting: with `@coinbase/agentkit` 0.10.x, some installs (seen with pnpm) resolve `@x402/svm` 2.3x against an older `@solana/kit`, and loading AgentKit fails with `ERR_PACKAGE_PATH_NOT_EXPORTED`. Pinning `@x402/svm` to `~2.27.0` (an npm `overrides` or pnpm `overrides` entry) fixes it.

This provider is also proposed for AgentKit itself: [coinbase/agentkit PR](https://github.com/coinbase/agentkit/pulls?q=weather+markets).

Information only, not financial advice. The service is not affiliated with Polymarket; observations are provisional and each market resolves on its own rules and resolution source.

## License

MIT

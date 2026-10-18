# Market Magnet Wall

Build a web app called “ShowzMarketWallz”.

Purpose:

Show simple, actionable options-based support, resistance, and magnet levels using free Yahoo Finance options data.

Data:

- Use Yahoo Finance for:

  - Current stock/ETF price

  - Options expirations

  - Calls and puts chain data

  - Open interest

  - Volume

  - Implied volatility

  - Gamma, if available

- If gamma is unavailable, still calculate OI-based levels and label gamma data as unavailable.

Core Features:

1. Ticker search

- User can enter any ticker: SPY, QQQ, NVDA, AAPL, MSFT, AMZN, META, TSLA.

- Add quick buttons for those tickers.

2. Expiration selector

- Show all available expirations.

- Add quick buttons:

  - Nearest expiration

  - Weekly

  - Monthly

3. Key levels dashboard

Display:

- Current Price

- Call Wall: largest call OI strike above current price

- Put Wall: largest put OI strike below current price

- OI Magnet: strike with highest total OI, calls + puts

- Estimated Gamma Wall: strike with highest gamma × OI

- Estimated Gamma Magnet: highest combined call/put gamma × OI

- Top 5 Support Levels: put OI below price

- Top 5 Resistance Levels: call OI above price

4. Calculations

- Total OI = call OI + put OI

- Call Wall = highest call OI above current price

- Put Wall = highest put OI below current price

- OI Magnet = highest total OI strike

- Estimated Gamma Score = open interest × gamma × 100

- Estimated Combined Gamma Score = call gamma score + put gamma score

- Distance from price = percentage difference from current price

5. Visual strike map

Create a clean horizontal strike chart:

- Strike prices on Y-axis

- Open interest/gamma score as bars

- Green = put support levels

- Red = call resistance levels

- Yellow = magnet/wall levels

- White marker = current price

- Clearly label Call Wall, Put Wall, OI Magnet, Estimated Gamma Wall

6. Market summary

Generate a short plain-English summary:

Example:

“SPY is trading at 733.17. Major resistance is near 740 based on call open interest. Major support is near 725 based on put open interest. The strongest magnet zone is 730.”

7. Historical snapshots

- Use Supabase to store daily snapshots by ticker and expiration.

- Save:

  - ticker

  - expiration

  - current price

  - call wall

  - put wall

  - OI magnet

  - estimated gamma wall

  - timestamp

- Allow viewing yesterday, last week, and last month.

8. UI

- Dark professional TradingView/Skylit-style dashboard.

- Clean cards, simple tables, and one main chart.

- Mobile responsive.

- Do not overcomplicate with options flow, unusual activity, order flow, or live trade alerts.

Important:

This is not true dealer GEX. Label it as “Estimated Gamma Score” because it uses Yahoo Finance data. Prioritize clarity and actionable levels.

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/9b1f6e80-a1a0-4027-9775-e770e8effec7).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

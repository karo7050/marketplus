import { computePnl } from "/home/z/my-project/src/lib/journal";
// Audit worked example: LONG ETH 3000→3300, margin $500, lev 2, fees 1.05, funding 0.30
const r = computePnl({ direction: "LONG", entry_price: 3000, exit_price: 3300, stop_loss: 2900, size_usd: 500, leverage: 2, fees_usd: 1.05, funding_fees_usd: 0.30 });
console.log("net pnl:", r.pnl_usd?.toFixed(4), "(expect 98.6500)");
console.log("roe:", r.roe_pct?.toFixed(2), "(expect 19.73)");
console.log("risk_usd:", r.risk_usd?.toFixed(2), "(expect 33.33)");
console.log("R:", r.r_multiple?.toFixed(3), "(expect 2.960)");
// SHORT 3000→2700, no costs
const s = computePnl({ direction: "SHORT", entry_price: 3000, exit_price: 2700, size_usd: 500, leverage: 2 });
console.log("short pnl:", s.pnl_usd?.toFixed(2), "(expect +100)");
// No margin → null (excluded from stats, honest)
const n = computePnl({ direction: "LONG", entry_price: 100, exit_price: 110, size_usd: null, leverage: null });
console.log("no-margin pnl:", n.pnl_usd, "(expect null)");

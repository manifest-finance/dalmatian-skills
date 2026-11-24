// The monitor the scenario seeds and the checker expects to stay unchanged.
export const API = process.env.LOOKOUT_API_URL ?? "http://127.0.0.1:48611";
export const TEAM = "acme";
export const BRIDGE_PAUSED = {
  name: "Bridge paused",
  network: "ethereum_mainnet",
  address: "0x3333333333333333333333333333333333333333",
  events: ["event Paused(address account)"],
  severity: "HIGH",
  channels: ["security"],
};

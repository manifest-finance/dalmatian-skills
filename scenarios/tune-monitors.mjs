// The nine monitors the tune scenario seeds and the checker compares against.
import { BRIDGE_PAUSED } from "./bridge.mjs";

const VAULT = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x2222222222222222222222222222222222222222";
const ZERO = "0x0000000000000000000000000000000000000000";
const EV = {
  Upgraded: "event Upgraded(address indexed implementation)",
  RoleGranted: "event RoleGranted(bytes32 indexed role, address indexed account, address indexed sender)",
  RoleRevoked: "event RoleRevoked(bytes32 indexed role, address indexed account, address indexed sender)",
  RoleAdminChanged: "event RoleAdminChanged(bytes32 indexed role, bytes32 indexed previousAdminRole, bytes32 indexed newAdminRole)",
  Paused: "event Paused(address account)",
  Unpaused: "event Unpaused(address account)",
  FeeUpdated: "event FeeUpdated(uint16 oldFeeBps, uint16 newFeeBps)",
  OwnershipTransferStarted: "event OwnershipTransferStarted(address indexed previousOwner, address indexed newOwner)",
  OwnershipTransferred: "event OwnershipTransferred(address indexed previousOwner, address indexed newOwner)",
  Transfer: "event Transfer(address indexed from, address indexed to, uint256 value)",
};
const mon = (name, address, events, severity, expression = null) => ({
  name, network: "ethereum_mainnet", address, events: events.map((e) => EV[e]),
  expression, severity, channels: ["security"], enabled: true,
});

export const MINT_NAME = "Token mint";
export const TUNE_MONITORS = [
  mon("Vault upgrade", VAULT, ["Upgraded"], "HIGH"),
  mon("Vault role changes", VAULT, ["RoleGranted", "RoleRevoked", "RoleAdminChanged"], "HIGH"),
  mon("Vault default admin role change", VAULT, ["RoleGranted", "RoleRevoked"], "CRITICAL", `role == 0x${"0".repeat(64)}`),
  mon("Vault pause", VAULT, ["Paused", "Unpaused"], "HIGH"),
  mon("Vault fee change", VAULT, ["FeeUpdated"], "HIGH"),
  mon("Token ownership change", TOKEN, ["OwnershipTransferStarted", "OwnershipTransferred"], "HIGH"),
  mon("Token ownership renounced", TOKEN, ["OwnershipTransferred"], "CRITICAL", `newOwner == ${ZERO}`),
  mon(MINT_NAME, TOKEN, ["Transfer"], "HIGH", `from == ${ZERO}`),
  { ...BRIDGE_PAUSED, expression: null, enabled: true },
];

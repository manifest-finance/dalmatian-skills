# Pattern catalog

Walk every row for every contract. A row applies when the source or ABI shows what the second column names. The event names here are what to look for in the ABI.

Put a pattern's events on one contract into one monitor. Split only where the severity differs or the Notes ask for a second monitor. A privileged setter whose event an earlier row already monitors needs no second monitor. Treasury outflow and Burst of activity get their own monitors whenever they apply.

| Pattern | Look for in source | Events | Default | Notes |
| --- | --- | --- | --- | --- |
| Proxy upgrade (UUPS, transparent, beacon) | `UUPSUpgradeable`, `_authorizeUpgrade`, `ERC1967Proxy`, `TransparentUpgradeableProxy`, `ProxyAdmin`, `UpgradeableBeacon`, `BeaconProxy` | `Upgraded`, `AdminChanged`, `BeaconUpgraded` | HIGH | |
| Access control | `AccessControl`, `onlyRole`, `grantRole`, role constants such as `PAUSER_ROLE` | `RoleGranted`, `RoleRevoked`, `RoleAdminChanged` | HIGH | A second monitor at CRITICAL for the default admin role (`role == 0x00…00`). |
| Ownership | `Ownable`, `Ownable2Step`, `onlyOwner`, `transferOwnership` | `OwnershipTransferred`, `OwnershipTransferStarted` | HIGH | CRITICAL when `newOwner` is the zero address. |
| Pause | `Pausable`, `whenNotPaused`, `pause()` | `Paused`, `Unpaused` | HIGH | |
| Mint and burn | `_mint`, `_burn`, public `mint` or `burn` functions | `Transfer` with `from` or `to` the zero address | HIGH | Offer `rate_limit` or `supply_change`; ask the user for the threshold, never guess it. |
| Privileged setters | Functions behind `onlyOwner`, `onlyRole` or a `msg.sender` check, and the events they `emit` | Each event emitted by a function behind an owner or role modifier | HIGH | Project specific; from the ABI. |
| Timelock | `TimelockController`, `schedule`, `execute`, a timelock address in the deployments | `CallScheduled`, `CallExecuted`, `Cancelled`, `MinDelayChange` | INFO, HIGH for `MinDelayChange` | |
| Price feed dependency | `AggregatorV3Interface`, `latestRoundData`, feed addresses in config | `AnswerUpdated` on the feed | HIGH | With `oracle_change`; ask for the percent and window. |
| Treasury outflow | A treasury or multisig address in config or deployments | `Transfer` with `from` a named treasury | HIGH | Ask for the address and threshold. |
| Burst of activity | Deposit, withdraw or bridge functions and their events | Deposit, withdraw or bridge events | INFO | With `frequency`; ask for window and threshold. |

## Conditions

Write zero values in full:

- Mint: `from == 0x0000000000000000000000000000000000000000`. Burn, when the contract can burn: `to == 0x0000000000000000000000000000000000000000`. Add these monitors in every case. A `rate_limit` or `supply_change` check, when the user gives a threshold, goes on a monitor of its own.
- Default admin role, on `RoleGranted` and `RoleRevoked`: `role == 0x0000000000000000000000000000000000000000000000000000000000000000`. Keep the HIGH monitor for all role events as well.
- Ownership renounced, on `OwnershipTransferred`: `newOwner == 0x0000000000000000000000000000000000000000`. Keep the HIGH ownership monitor as well.

## Severity

- HIGH: a privileged change that should be rare and known in advance.
- CRITICAL: only a condition that means something is wrong now.
- INFO: context.

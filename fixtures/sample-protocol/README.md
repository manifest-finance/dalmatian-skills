# Sample protocol

An invented protocol ("Harbor") used by the skill scenarios. It is illustrative:
the contracts are not built here, and the addresses in `deployments.json` are
placeholders.

- `src/HarborVault.sol`: UUPS upgradeable vault with `AccessControl` (`PAUSER_ROLE`,
  `UPGRADER_ROLE`), `Pausable`, and `setFeeBps` emitting `FeeUpdated`, and an admin-only `sweep` that emits no event.
- `src/HarborToken.sol`: `Ownable2Step` ERC-20 with an owner-only `mint`.
- `out/*/*.json`: hand-written ABIs, written to match the sources including
  inherited events. They carry only an `abi` array, which lists the constructor,
  functions and events and omits custom errors. For the scenarios the ABI files
  are the authority, not the Solidity.
- `deployments.json`: contract addresses per network.

import { startMock } from "./server.js";

const mock = await startMock({ port: 48611, autoApprove: !process.argv.includes("--no-auto-approve"),
  // --no-billing: answer upgrades as a deployment with billing off does (503, billing not configured).
  billing: !process.argv.includes("--no-billing"),
});
console.log(mock.url);

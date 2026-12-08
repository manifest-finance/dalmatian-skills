import { startMock } from "./server.js";

const mock = await startMock({ port: 48611, autoApprove: !process.argv.includes("--no-auto-approve"),
  // --no-billing: answer upgrades as staging does until lookout-api #64 deploys (503, billing not configured).
  billing: !process.argv.includes("--no-billing"),
});
console.log(mock.url);

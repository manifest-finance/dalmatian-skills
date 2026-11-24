import { startMock } from "./server.js";

const mock = await startMock({ port: 48611, autoApprove: !process.argv.includes("--no-auto-approve") });
console.log(mock.url);

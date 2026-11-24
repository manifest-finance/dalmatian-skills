import { startMock } from "./server.js";

const mock = await startMock({ port: 48611, autoApprove: true });
console.log(mock.url);

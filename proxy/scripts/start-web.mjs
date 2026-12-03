// Run web-only tasks without starting optional native build processes.
process.env.AUTO_START_NATIVE_SERVICES = "0";
await import("../server.js");

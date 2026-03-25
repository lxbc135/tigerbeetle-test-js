#!/usr/bin/env node

import { setTimeout } from "node:timers/promises";
import { RateLimiting } from "./rate-limiting.js";

const [, , ...args] = process.argv;

console.log("tigerbeetle-test-js CLI");
console.log("Args:", args);

async function main() {
  let client: RateLimiting | undefined;
  try {
    const client = await RateLimiting.createRateLimiting();
    const userAccount = await client.createUserAccount();
    for (let i = 0; i < 10; i++) {
      const pendingId = await userAccount.pending();
      await setTimeout(100); // Simulate processing time
      await userAccount.post(pendingId);
      console.log(`Request ${i + 1} processed successfully.`);
      await setTimeout(100); // pace
    }
  } catch (err) {
    console.error(err);
  } finally {
    client?.close();
  }
}

main().catch((err) => {
  console.error("Unexpected error:", err);
  process.exit(1);
});

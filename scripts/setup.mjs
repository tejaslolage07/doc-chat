// Creates api/.env from api/.env.example with a random JWT_SECRET. Never overwrites an existing api/.env.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const example = join(root, "api", ".env.example");
const target = join(root, "api", ".env");

if (existsSync(target)) {
  console.log("api/.env already exists, leaving it unchanged.");
  process.exit(0);
}

const template = readFileSync(example, "utf8");
if (!/^JWT_SECRET=.*$/m.test(template)) {
  console.error("api/.env.example has no JWT_SECRET line.");
  process.exit(1);
}
const secret = randomBytes(32).toString("hex");
try {
  // flag "wx" fails instead of overwriting if the file appeared in the meantime
  writeFileSync(target, template.replace(/^JWT_SECRET=.*$/m, `JWT_SECRET=${secret}`), { flag: "wx", mode: 0o600 });
} catch (err) {
  if (err && err.code === "EEXIST") {
    console.log("api/.env already exists, leaving it unchanged.");
    process.exit(0);
  }
  throw err;
}
console.log("Created api/.env with a random JWT_SECRET.");
console.log("Now add your OpenAI API key to api/.env");

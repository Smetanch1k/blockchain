import fs from "node:fs";

const source = fs.readFileSync(new URL("../../index.html", import.meta.url), "utf8");
const marker = "<script>\n/* ===================== Настройки и ABI ===================== */";
if (!source.includes(marker)) throw new Error("marker not found");

const e2e = source
  .replace(
    marker,
    '<script src="tests/scripts/mock-wallet.js"></script>\n' + marker
  )
  .replace("<title>", "<title>E2E · ");

fs.writeFileSync(new URL("../../e2e.html", import.meta.url), e2e);
console.log("e2e.html created");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const snippet = readFileSync(new URL("paylink-careers.html", import.meta.url), "utf8");
const script = snippet.match(/<script>([\s\S]*?)<\/script>/)[1];

function node(tag, content = "") {
  return {
    tag, textContent: content, children: [],
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    get childElementCount() { return this.children.length; },
  };
}

async function mount(fetch, code = "PUBLIC-BOARD") {
  const root = node("div");
  const status = node("p");
  root.append(status);
  root.dataset = { boardCode: code };
  root.querySelector = () => status;
  runInNewContext(script, {
    document: { createElement: node, querySelectorAll: () => [root] }, fetch, URL, URLSearchParams,
  });
  await new Promise(resolve => setImmediate(resolve));
  return { root, status };
}

test("requests the public board without cookies and builds one posting-specific apply link", async () => {
  const { root } = await mount(async (url, options) => {
    assert.equal(url, "https://mypaylink.app/api/public/job-board/board");
    assert.equal(options.credentials, "omit");
    assert.equal(options.body.get("code"), "PUBLIC-BOARD");
    return { ok: true, json: async () => ({ postings: [{
      ref: "listing-1", title: "<img src=x>", workerClassification: "employee", scheduleType: "full_time",
    }] }) };
  });
  const card = root.children[0].children[0];
  assert.equal(card.children[0].textContent, "<img src=x>");
  const link = card.children.at(-1);
  assert.equal(link.textContent, "Apply");
  assert.equal(link.href, "https://mypaylink.app/jobs#board=PUBLIC-BOARD&job=listing-1");
});

test("reports empty and unavailable boards and skips unconfigured embeds", async () => {
  const empty = await mount(async () => ({ ok: true, json: async () => ({ postings: [] }) }));
  assert.match(empty.status.textContent, /no open positions/i);
  const failed = await mount(async () => ({ ok: false }));
  assert.equal(failed.status.children[0].href, "https://mypaylink.app/jobs#board=PUBLIC-BOARD");
  let requested = false;
  const unconfigured = await mount(async () => { requested = true; }, "YOUR-COMPANY-BOARD-CODE");
  assert.equal(requested, false);
  assert.match(unconfigured.status.textContent, /not configured/i);
});

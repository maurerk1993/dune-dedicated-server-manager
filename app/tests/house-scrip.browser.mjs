// Against the local Vite dev server only. The fixture mocks every Tauri call.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 760 }, locale:"en-US" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const url = new URL("/tests/house-scrip.html", process.env.VITE_TEST_URL || "http://127.0.0.1:1420");
  assert.equal(url.hostname, "127.0.0.1");
  await page.clock.install();
  await page.goto(url.href);
  await page.getByRole("button",{name:"House Script",exact:true}).click();
  assert.equal(await page.getByRole("button",{name:"Publish",exact:true}).count(),0);
  const amount = page.getByRole("textbox",{name:"House Scrip amount"});
  const review = page.getByRole("button",{name:"Review grant"});
  const select = async (name, characterId) => {
    await page.getByRole("button",{name,exact:false}).first().click();
    await page.getByRole("button",{name:new RegExp("Character #" + characterId)}).click();
  };
  await select("Pick a character","9007199254740994");
  await page.getByText("The player is still online.").waitFor();
  assert.ok(await amount.isDisabled());
  assert.ok(await review.isDisabled());
  await select("Sample","9007199254740993");
  await page.getByText("Current balance: 9,007,199,254,740,999").waitFor();
  await amount.fill("7");
  await review.click();
  const dialog = page.getByRole("alertdialog");
  assert.match(await dialog.innerText(),/Add 7 House Scrip to Sample \(character #9007199254740993\)/);
  const submit = dialog.getByRole("button",{name:"Grant House Scrip",exact:true});
  assert.ok(await submit.isDisabled());
  const confirm = dialog.getByRole("textbox",{name:"Type GRANT HOUSE SCRIP to confirm"});
  await confirm.fill("GRANT HOUSE SCRIP");
  await page.clock.fastForward(61_000);
  await page.getByText(/balance check expired/).waitFor();
  await dialog.waitFor({state:"hidden"});
  assert.equal(await page.evaluate(()=>window.houseScripTest.posts.length),0);
  await page.getByRole("button",{name:"Refresh balance"}).click();
  await review.click();
  await confirm.fill("GRANT HOUSE SCRIP");
  await submit.click();
  await page.getByText(/Granted 7 House Scrip to Sample. Verified balance: 9,007,199,254,741,006/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.houseScripTest.posts), [{
    characterId:"9007199254740993", controllerId:"9007199254740995", expectedBalance:"9007199254740999",
    amount:7, confirm:"GRANT HOUSE SCRIP",
  }]);
  await page.getByRole("button",{name:"Refresh balance"}).click();
  await amount.fill("5");
  await review.click();
  await confirm.fill("GRANT HOUSE SCRIP");
  await page.evaluate(()=>{window.houseScripTest.loseReply=true;});
  await submit.click();
  await page.getByText(/No grant was confirmed. Refresh and check the balance/).waitFor();
  assert.ok(await review.isDisabled());
  await page.clock.fastForward(60_000);
  assert.equal(await page.evaluate(()=>window.houseScripTest.posts.length),2,"a lost response is never retried");
  assert.deepEqual(errors,[]);
  console.log("PASS: Progression option; exact character switch; offline enforcement; expired confirmation; verified balance; no retry after lost reply.");
} finally { await browser.close(); }

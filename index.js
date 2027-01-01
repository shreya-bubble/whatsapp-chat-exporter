const { chromium } = require('playwright');
const fs = require('fs');
const crypto = require('crypto');

const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

// Keeps letters and numbers from every language. The short code comes from the
// full name, so two different names can never share a file.
function toFileName(groupName) {
    const name = groupName.normalize('NFC');
    const readable = Array.from(name.replace(/[^\p{L}\p{M}\p{N}]/gu, '_')).slice(0, 50).join('');
    const code = crypto.createHash('sha256').update(name).digest('hex').slice(0, 8);
    return `${readable}_${code}`;
}

(async () => {
    console.log("🚀 Starting extraction...");

    const context = await chromium.launchPersistentContext('./user-data', {
        headless: false,
        slowMo: 150
    });

    try {
        await extractChats(context);
    } catch (err) {
        console.error(`❌ Stopped: ${err.message}`);
        process.exitCode = 1;
    } finally {
        await context.close().catch(() => {});
    }
})();

async function extractChats(context) {
    const page = await context.newPage();

    await page.goto('https://web.whatsapp.com');

    // 🔐 wait for the chat list, which only appears once logged in
    console.log("🔐 Waiting for WhatsApp to open. Scan the QR code if asked...");
    try {
        await page.waitForSelector('#pane-side', { timeout: LOGIN_TIMEOUT_MS });
    } catch (err) {
        if (err.name !== 'TimeoutError') throw err;
        throw new Error("the chat list did not appear in time. Log in and run again.");
    }
    await page.waitForTimeout(5000);

    // 📁 ensure data folder exists
    if (!fs.existsSync('data')) {
        fs.mkdirSync('data');
    }

    // 🧠 already processed chats
    const existingFiles = new Set(
        fs.readdirSync('data').map(f => f.replace('.json', ''))
    );

    console.log(`📁 Already processed: ${existingFiles.size} chats`);

    // 🔥 STEP 1: LOAD ALL CHATS (scroll sidebar)
    console.log("📜 Loading all chats...");

    let previousCount = 0;
    let sameCountTimes = 0;

    while (true) {
        const chats = await page.$$('div[tabindex="0"]');
        const currentCount = chats.length;

        console.log(`➡️ Loaded chats: ${currentCount}`);

        if (currentCount === previousCount) {
            sameCountTimes++;
        } else {
            sameCountTimes = 0;
        }

        if (sameCountTimes >= 5) {
            console.log("✅ All chats loaded");
            break;
        }

        previousCount = currentCount;

        await page.mouse.wheel(0, 2000);
        await page.waitForTimeout(1500);
    }

    // 🔥 STEP 2: GET FINAL CHAT LIST
    const chats = await page.$$('div[tabindex="0"]');

    console.log(`📦 Total chats loaded: ${chats.length}`);


    // 🔥 STEP 3: PROCESS CHATS
    let i = 0;
    let totalChats = await page.$$eval('div[tabindex="0"]', els => els.length);

    console.log(`📦 Total chats loaded: ${totalChats}`);

    const savedThisRun = new Set();
    let newCount = 0;
    let retryCount = 0;

    while (i < totalChats) {
        try {
            const chats = await page.$$('div[tabindex="0"]');

            if (i >= chats.length) break;

            await chats[i].click();
            await page.waitForTimeout(2500);

            const groupName = await page.$eval(
                'header span[dir="auto"]',
                el => el.innerText
            );

            const safeName = toFileName(groupName);

            if (savedThisRun.has(safeName)) {
                console.log(`⚠️ Not saved: "${groupName}" has the same name as a chat already saved in this run`);
                i++;
                retryCount = 0;
                continue;
            }

            if (existingFiles.has(safeName)) {
                console.log(`⏭️ Skipping: ${groupName}`);
                i++;
                retryCount = 0;
                continue;
            }

            console.log(`📂 Processing: ${groupName}`);

            // scroll chat
            for (let j = 0; j < 25; j++) {
                await page.keyboard.press('PageUp');
                await page.waitForTimeout(400);
            }

            const messages = await page.$$eval(
                'div.copyable-text',
                nodes => nodes.map(n => n.innerText)
            );

            const chatData = {
                groupName,
                extractedAt: new Date().toISOString(),
                messageCount: messages.length,
                messages: messages.map(m => ({ raw: m }))
            };

            fs.writeFileSync(
                `data/${safeName}.json`,
                JSON.stringify(chatData, null, 2)
            );

            console.log(`✅ Saved ${safeName}.json`);

            savedThisRun.add(safeName);
            newCount++;
            i++;
            retryCount = 0;

        } catch (err) {
            retryCount++;

            console.log(`⚠️ Retry chat ${i} (${retryCount})`);

            if (retryCount >= 3) {
                console.log(`⏭️ Skipping stuck chat ${i}`);
                i++;
                retryCount = 0;
            }

            await page.waitForTimeout(2000);
        }
    }

    console.log(`🎉 Done! New chats: ${newCount}`);
    console.log(`🎉 Done! New chats: ${newCount}`);

    console.log(`🎉 Extraction complete! New chats added: ${newCount}`);
}

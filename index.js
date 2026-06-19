require("dotenv").config();
const { ethers } = require("ethers");

const WS_URL = "wss://go.getblock.us/b8f01b5882964453abeeb9e78ef1734d";

const CONFIRMATIONS =
  parseInt(process.env.CONFIRMATIONS_BEFORE_WITHDRAWAL) || 1;

let provider;
let depositWallet;
let depositWalletAddress;

let isSweeping = false;
let isReconnecting = false;
let reconnectAttempts = 0;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildProviderAndWallet() {
  provider = new ethers.providers.WebSocketProvider(WS_URL);

  depositWallet = new ethers.Wallet(
    process.env.DEPOSIT_WALLET_PRIVATE_KEY,
    provider
  );

  depositWalletAddress = depositWallet.address;
}

function attachWsHandlers() {
  const ws = provider._websocket;

  ws.on("open", () => {
    reconnectAttempts = 0;
    isReconnecting = false;
    console.log("🟢 WebSocket connected");
  });

  ws.on("close", (code) => {
    console.log(`🔴 WebSocket closed (code=${code}). Reconnecting...`);
    reconnect();
  });

  ws.on("error", (err) => {
    console.log("🔴 WebSocket error. Reconnecting...", err?.message || err);
    reconnect();
  });
}

async function reconnect() {
  if (isReconnecting) return;
  isReconnecting = true;

  reconnectAttempts += 1;
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts - 1), 20000);

  try {
    try {
      provider?.destroy?.();
    } catch (_) {}

    await sleep(delay);

    buildProviderAndWallet();
    attachWsHandlers();

    console.log(`🧠 Reconnect attempt #${reconnectAttempts} (waited ${delay}ms)`);
  } catch (e) {
    console.error("⚠️ Reconnect failed:", e);
    isReconnecting = false;
    reconnect();
  }
}

async function sweepIfPossible() {
  if (isSweeping) return;

  try {
    const balance = await provider.getBalance(depositWalletAddress);

    const gasPrice = (await provider.getGasPrice()).mul(110).div(100);
    const gasLimit = 21000;
    const maxGasFee = gasPrice.mul(gasLimit);

    if (balance.lte(maxGasFee)) return;

    console.log(
      `🎯 Sweep trigger: balance=${ethers.utils.formatEther(
        balance
      )} BNB`
    );

    isSweeping = true;
    try {
      await handleWithdrawal(balance, gasPrice, gasLimit, maxGasFee);
    } finally {
      isSweeping = false;
    }
  } catch (err) {
    console.error("⚠️ Error checking balance:", err?.message || err);
  }
}

async function handleWithdrawal(currentBalance, gasPrice, gasLimit, maxGasFee) {
  if (currentBalance.lte(maxGasFee)) {
    console.log("❌ Not enough balance to cover gas.");
    return;
  }

  const withdrawalAmount = currentBalance.sub(maxGasFee);

  const tx = {
    to: process.env.VAULT_WALLET_ADDRESS,
    value: withdrawalAmount,
    gasPrice,
    gasLimit,
    nonce: await provider.getTransactionCount(
      depositWalletAddress,
      "pending"
    ),
    chainId: 56,
  };

  try {
    const sentTx = await depositWallet.sendTransaction(tx);

    console.log(
      `🚀 Sent: ${ethers.utils.formatEther(withdrawalAmount)} BNB`
    );
    console.log("TX Hash:", sentTx.hash);

    const receipt = await sentTx.wait(CONFIRMATIONS);

    console.log(
      `🧾 Confirmed with ${CONFIRMATIONS} block(s) in block ${receipt.blockNumber}`
    );
  } catch (err) {
    console.error("⚠️ Withdrawal failed:", err?.message || err);
  }
}

async function main() {
  if (!process.env.DEPOSIT_WALLET_PRIVATE_KEY) {
    throw new Error("Missing DEPOSIT_WALLET_PRIVATE_KEY");
  }
  if (!process.env.VAULT_WALLET_ADDRESS) {
    throw new Error("Missing VAULT_WALLET_ADDRESS");
  }

  buildProviderAndWallet();
  attachWsHandlers();

  console.log(`👀 Watching ${depositWalletAddress}...`);

  setInterval(sweepIfPossible, 5000);
}

main().catch((e) => console.error("💥 Fatal:", e));
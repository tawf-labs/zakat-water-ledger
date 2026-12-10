/**
 * Uji encoding depositEth untuk scripts/fund.ts.
 *
 * Inbox Arbitrum Sepolia yang deployed memakai depositEth() tanpa argumen dan
 * mencreditkan msg.sender di L2. Tes ini memastikan fund.ts tidak memakai
 * depositEth(address) yang deprecated dan setiap EOA menerima deposit di alamat
 * yang sama persis dengan pengirimnya.
 *
 * Tes ini tidak mengirim transaksi ke jaringan mana pun.
 */
import { expect } from "chai";
import { ethers } from "hardhat";
import { keccak256, toUtf8Bytes } from "ethers";
import {
  DEPOSIT_ETH_SELECTOR,
  INBOX_ABI,
  INBOX_ADDRESS,
  buildDepositRequest,
  encodeDepositEth,
  l2RecipientForEoa,
} from "../scripts/fund";

const WALLETS = [
  "0x732154D9D7b88b41b66e616AFe743566455e6936",
  "0xDEc4638a0df5DBd66F2b4eA9c6A89d555c46bC93",
  "0x32071870f0fAFE2c08347f1fe1Bc4C30688a72B4",
];

describe("fund.ts Inbox ABI", () => {
  it("memakai selector depositEth() tanpa argumen", () => {
    expect(DEPOSIT_ETH_SELECTOR).to.equal("0x439370b1");
    expect(encodeDepositEth()).to.equal(DEPOSIT_ETH_SELECTOR);
    expect(keccak256(toUtf8Bytes("depositEth()")).slice(0, 10)).to.equal(DEPOSIT_ETH_SELECTOR);
  });

  it("tidak mengirim argumen alamat tujuan", () => {
    const iface = new ethers.Interface(INBOX_ABI);
    const fn = iface.getFunction("depositEth");
    expect(fn).to.not.equal(undefined);
    expect(fn?.inputs.length).to.equal(0);
    expect(encodeDepositEth()).to.have.length(10);
    expect(() => iface.encodeFunctionData("depositEth", [WALLETS[0]])).to.throw();
  });

  it("menolak selector depositEth(address) yang deprecated", () => {
    const legacy = keccak256(toUtf8Bytes("depositEth(address)")).slice(0, 10);
    expect(legacy).to.not.equal(DEPOSIT_ETH_SELECTOR);
    expect(encodeDepositEth()).to.not.equal(legacy);
  });

  it("membangun permintaan deposit ke Inbox resmi", () => {
    const request = buildDepositRequest(ethers.parseEther("0.25"));
    expect(request.to).to.equal(INBOX_ADDRESS);
    expect(request.data).to.equal(DEPOSIT_ETH_SELECTOR);
    expect(request.value).to.equal(ethers.parseEther("0.25"));
  });

  it("mencreditkan setiap EOA di alamat yang sama di L2", () => {
    for (const wallet of WALLETS) {
      expect(l2RecipientForEoa(wallet)).to.equal(ethers.getAddress(wallet));
    }
  });
});

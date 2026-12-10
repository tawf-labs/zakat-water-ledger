/**
 * seed.ts: memberi peran dan mengirim 20 kejadian pertama dari data/manifest.csv
 * ke kontrak yang sudah di-deploy (deployments/<network>.json).
 * Dipakai untuk sepolia maupun arbitrumSepolia. Tidak mencetak kunci.
 */
import { ethers, network } from "hardhat";
import fs from "node:fs";
import path from "node:path";
import type { ZakatWaterLedger } from "../typechain-types";

const ROOT = path.resolve(__dirname, "..");
const STATUS: Record<string, number> = {
  Planned: 0,
  FundsTransferred: 1,
  FacilityInstalled: 2,
  WaterDelivered: 3,
};

interface ManifestRow {
  eventId: string;
  districtCode: number;
  hazardClass: number;
  activityStatus: string;
  docHash: string;
}

function readManifest(): ManifestRow[] {
  const file = path.join(ROOT, "data", "manifest.csv");
  if (!fs.existsSync(file)) {
    throw new Error(`[seed] ${file} belum ada. Jalankan npm run prepare-data terlebih dahulu.`);
  }
  const lines = fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  const header =
    lines
      .shift()
      ?.split(",")
      .map((cell) => cell.trim()) ?? [];
  const expected = ["eventId", "kode_bps", "hazardClass", "activityStatus", "docHash"];
  if (header.join(",") !== expected.join(",")) {
    throw new Error(`[seed] header manifest tidak sesuai: ${header.join(",")}`);
  }
  return lines.map((line) => {
    const cells = line.split(",").map((cell) => cell.trim());
    const status = cells[3];
    if (!(status in STATUS)) {
      throw new Error(`[seed] activityStatus tidak dikenal: ${status}`);
    }
    return {
      eventId: cells[0],
      districtCode: Number(cells[1]),
      hazardClass: Number(cells[2]),
      activityStatus: status,
      docHash: cells[4],
    };
  });
}

async function main(): Promise<void> {
  const networkName = network.name;
  const deploymentFile = path.join(ROOT, "deployments", `${networkName}.json`);
  if (!fs.existsSync(deploymentFile)) {
    throw new Error(`[seed] ${deploymentFile} belum ada. Jalankan deploy dulu.`);
  }
  const deployment = JSON.parse(fs.readFileSync(deploymentFile, "utf8")) as {
    contract_address: string;
  };

  const signers = await ethers.getSigners();
  if (signers.length < 3) {
    throw new Error("[seed] dibutuhkan tiga signer: admin, reporter, verifier");
  }
  const [admin, reporter, verifier] = signers;
  const contract = (await ethers.getContractAt(
    "ZakatWaterLedger",
    deployment.contract_address,
  )) as unknown as ZakatWaterLedger;

  const rows = readManifest().slice(0, 20);
  console.log(
    `[seed] network=${networkName} kontrak=${deployment.contract_address} jumlah=${rows.length}`,
  );

  if (!(await contract.hasRole(await contract.REPORTER_ROLE(), reporter.address))) {
    await (await contract.connect(admin).grantReporter(reporter.address)).wait();
  }
  if (!(await contract.hasRole(await contract.VERIFIER_ROLE(), verifier.address))) {
    await (await contract.connect(admin).grantVerifier(verifier.address)).wait();
  }

  for (const row of rows) {
    const eventId = ethers.encodeBytes32String(row.eventId);
    let exists = false;
    try {
      await contract.versionCount(eventId);
      exists = true;
    } catch {
      exists = false;
    }
    if (exists) {
      console.log(`[seed] ${row.eventId} sudah ada, dilewati`);
      continue;
    }
    const tx = await contract.connect(reporter).submitRecord(
      eventId,
      row.districtCode,
      row.hazardClass,
      0, // bmkgStatus unknown, tidak ada di korpus
      STATUS[row.activityStatus],
      row.docHash,
    );
    const receipt = await tx.wait();
    console.log(`[seed] ${row.eventId} tx=${tx.hash} gas=${receipt?.gasUsed ?? 0n}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

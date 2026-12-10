/**
 * deploy.ts: deploy ZakatWaterLedger dan menyimpan deployments/<network>.json.
 * Kunci dibaca hanya dari .env lewat hardhat.config.ts. Tidak pernah mencetak kunci.
 */
import hre, { ethers } from "hardhat";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const ROOT = path.resolve(__dirname, "..");

function compilerVersion(): string {
  const solidity = hre.config.solidity as unknown as {
    compilers: Array<{ version?: string }>;
  };
  return solidity.compilers[0]?.version ?? "0.8.24";
}

function commitHash(): string {
  try {
    return execSync("git rev-parse HEAD", { cwd: ROOT, stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

async function main(): Promise<void> {
  const networkName = (await ethers.provider.getNetwork()).name;
  const [admin] = await ethers.getSigners();
  console.log(`[deploy] network=${networkName} deployer=${admin.address}`);

  const factory = await ethers.getContractFactory("ZakatWaterLedger", admin);
  const contract = await factory.deploy();
  const deploymentTx = contract.deploymentTransaction();
  if (deploymentTx === null) {
    throw new Error("[deploy] transaksi deploy tidak tersedia");
  }
  const receipt = await deploymentTx.wait();
  if (receipt === null) {
    throw new Error("[deploy] receipt deploy tidak tersedia");
  }

  const output = {
    contract_address: await contract.getAddress(),
    deploy_tx: deploymentTx.hash,
    block: receipt.blockNumber,
    compiler_version: compilerVersion(),
    commit_hash: commitHash(),
  };

  const dir = path.join(ROOT, "deployments");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${networkName}.json`);
  fs.writeFileSync(file, `${JSON.stringify(output, null, 2)}\n`, "utf8");
  console.log(`[deploy] tersimpan di ${file}`);
  console.log(`[deploy] alamat ${output.contract_address}, tx ${output.deploy_tx}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});

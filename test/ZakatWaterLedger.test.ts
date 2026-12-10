/**
 * Uji unit ZakatWaterLedger.
 *
 * FIXTURE di bawah memakai id TEST001...TEST004 yang sengaja palsu untuk uji lokal.
 * Untuk menjalankan paper, pakai empat event nyata dari data/manifest.csv (DATA_MASTER, 76 event)
 * lewat ZWL_PAPER=true pada scripts/run-scenarios.ts. Jangan mencampur fixture ini dengan data paper.
 */
import { expect } from "chai";
import { ethers } from "hardhat";
import { encodeBytes32String, keccak256, toUtf8Bytes } from "ethers";
import type { ZakatWaterLedger__factory } from "../typechain-types";

const id = (value: string): string => encodeBytes32String(value);
const h = (value: string): string => keccak256(toUtf8Bytes(value));

const FIXTURE = {
  a: "TEST001",
  b: "TEST002",
  c: "TEST003",
  d: "TEST004",
  docA: h("TEST-DOC-A-ORIGINAL"),
  docB: h("TEST-DOC-B-ORIGINAL"),
  docC: h("TEST-DOC-C-ORIGINAL"),
  docD: h("TEST-DOC-D-ORIGINAL"),
  docAmended: h("TEST-DOC-D-AMENDED"),
  evidence: h("TEST-FIELD-EVIDENCE"),
  evidenceB: h("TEST-FIELD-EVIDENCE-B"),
};

async function deploy() {
  const [admin, reporter, verifier, outsider] = await ethers.getSigners();
  const factory = (await ethers.getContractFactory(
    "ZakatWaterLedger",
  )) as unknown as ZakatWaterLedger__factory;
  const contract = await factory.deploy();
  await contract.waitForDeployment();
  await (await contract.grantReporter(reporter.address)).wait();
  await (await contract.grantVerifier(verifier.address)).wait();
  return { contract, admin, reporter, verifier, outsider };
}

describe("ZakatWaterLedger", () => {
  describe("F1: peran", () => {
    it("admin memberi REPORTER_ROLE dan VERIFIER_ROLE", async () => {
      const { contract, reporter, verifier } = await deploy();
      expect(await contract.hasRole(await contract.REPORTER_ROLE(), reporter.address)).to.equal(
        true,
      );
      expect(await contract.hasRole(await contract.VERIFIER_ROLE(), verifier.address)).to.equal(
        true,
      );
    });

    it("non-admin tidak bisa memberi peran", async () => {
      const { contract, outsider } = await deploy();
      await expect(contract.connect(outsider).grantReporter(outsider.address)).to.be.reverted;
      await expect(contract.connect(outsider).grantVerifier(outsider.address)).to.be.reverted;
    });

    it("alamat tanpa peran tidak bisa submitRecord", async () => {
      const { contract, outsider } = await deploy();
      await expect(
        contract.connect(outsider).submitRecord(id(FIXTURE.a), 3501, 2, 0, 3, FIXTURE.docA),
      ).to.be.reverted;
    });
  });

  describe("F2: submitRecord", () => {
    it("membuat versi 1 dan menyimpan field dengan benar", async () => {
      const { contract, reporter } = await deploy();
      await expect(
        contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 1, 3, FIXTURE.docA),
      )
        .to.emit(contract, "RecordSubmitted")
        .withArgs(id(FIXTURE.a), 1, reporter.address);

      const record = await contract.getRecord(id(FIXTURE.a));
      expect(record.districtCode).to.equal(3501);
      expect(record.hazardClass).to.equal(2);
      expect(record.bmkgStatus).to.equal(1);
      expect(record.count).to.equal(1);
      expect(record.latestDocHash).to.equal(FIXTURE.docA);
      const version = await contract.getVersion(id(FIXTURE.a), 1);
      expect(version.version).to.equal(1);
      expect(version.reporter).to.equal(reporter.address);
      expect(version.evidenceHash).to.equal(ethers.ZeroHash);
      expect(version.reason).to.equal("");
    });

    it("menolak event yang sudah ada", async () => {
      const { contract, reporter } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await expect(
        contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docB),
      )
        .to.be.revertedWithCustomError(contract, "EventAlreadyExists")
        .withArgs(id(FIXTURE.a));
    });

    it("menolak docHash yang dipakai event lain", async () => {
      const { contract, reporter } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await expect(
        contract.connect(reporter).submitRecord(id(FIXTURE.b), 3502, 2, 0, 0, FIXTURE.docA),
      )
        .to.be.revertedWithCustomError(contract, "DocumentAlreadyUsed")
        .withArgs(id(FIXTURE.a));
    });
  });

  describe("F3: attest", () => {
    it("menolak evidence hash nol", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await expect(
        contract.connect(verifier).attest(id(FIXTURE.a), 1, ethers.ZeroHash),
      ).to.be.revertedWithCustomError(contract, "EmptyEvidence");
    });

    it("menolak verifier yang sama dengan reporter versi itu (SelfAttestation)", async () => {
      const { contract, reporter } = await deploy();
      await (await contract.grantVerifier(reporter.address)).wait();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await expect(
        contract.connect(reporter).attest(id(FIXTURE.a), 1, FIXTURE.evidence),
      ).to.be.revertedWithCustomError(contract, "SelfAttestation");
    });

    it("verifier berbeda menyimpan bukti dan menghapus NO_FIELD_EVIDENCE pada versi itu", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 3, FIXTURE.docA)
      ).wait();
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(1);
      await expect(contract.connect(verifier).attest(id(FIXTURE.a), 1, FIXTURE.evidence))
        .to.emit(contract, "RecordAttested")
        .withArgs(id(FIXTURE.a), 1, verifier.address);
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(0);
      const version = await contract.getVersion(id(FIXTURE.a), 1);
      expect(version.evidenceHash).to.equal(FIXTURE.evidence);
      expect(version.verifier).to.equal(verifier.address);
    });

    it("boleh menandatangani versi lama", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 3, FIXTURE.docA)
      ).wait();
      await (
        await contract
          .connect(reporter)
          .amendRecord(id(FIXTURE.a), h("TEST-DOC-A-V2"), 3, "amandemen")
      ).wait();
      await (await contract.connect(verifier).attest(id(FIXTURE.a), 1, FIXTURE.evidenceB)).wait();
      expect((await contract.getVersion(id(FIXTURE.a), 1)).evidenceHash).to.equal(
        FIXTURE.evidenceB,
      );
      expect((await contract.getVersion(id(FIXTURE.a), 2)).evidenceHash).to.equal(ethers.ZeroHash);
    });
  });

  describe("F4: amendRecord", () => {
    it("menambah versi baru, versi lama tetap terbaca, dan memberi flag", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 0, FIXTURE.docA)
      ).wait();
      await (
        await contract
          .connect(reporter)
          .amendRecord(id(FIXTURE.a), FIXTURE.docAmended, 3, "koreksi angka")
      ).wait();
      expect(await contract.versionCount(id(FIXTURE.a))).to.equal(2);
      expect((await contract.getVersion(id(FIXTURE.a), 1)).docHash).to.equal(FIXTURE.docA);
      const latest = await contract.getVersion(id(FIXTURE.a), 2);
      expect(latest.docHash).to.equal(FIXTURE.docAmended);
      expect(latest.reason).to.equal("koreksi angka");
      expect(latest.flags).to.equal(1);
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(1);

      await (await contract.connect(verifier).attest(id(FIXTURE.a), 2, FIXTURE.evidence)).wait();
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(0);
    });

    it("AMENDED_AFTER_ATTESTATION bila versi sebelumnya sudah di-attest", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 0, FIXTURE.docA)
      ).wait();
      await (await contract.connect(verifier).attest(id(FIXTURE.a), 1, FIXTURE.evidence)).wait();
      await expect(
        contract
          .connect(reporter)
          .amendRecord(id(FIXTURE.a), FIXTURE.docAmended, 0, "after attest"),
      )
        .to.emit(contract, "RecordAmended")
        .withArgs(id(FIXTURE.a), 2, reporter.address);
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(2);
      expect((await contract.getVersion(id(FIXTURE.a), 1)).docHash).to.equal(FIXTURE.docA);
    });

    it("menolak docHash yang dipakai event lain", async () => {
      const { contract, reporter } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.b), 3502, 1, 0, 0, FIXTURE.docB)
      ).wait();
      await expect(
        contract
          .connect(reporter)
          .amendRecord(id(FIXTURE.a), FIXTURE.docB, 0, "pakai docHash event lain"),
      )
        .to.be.revertedWithCustomError(contract, "DocumentAlreadyUsed")
        .withArgs(id(FIXTURE.b));
    });

    it("menolak event yang tidak dikenal", async () => {
      const { contract, reporter } = await deploy();
      await expect(contract.connect(reporter).amendRecord(id(FIXTURE.a), FIXTURE.docA, 0, "alasan"))
        .to.be.revertedWithCustomError(contract, "UnknownEvent")
        .withArgs(id(FIXTURE.a));
    });
  });

  describe("F5: getRecord, getVersion, versionCount", () => {
    it("mengembalikan data dan me-revert untuk event tidak dikenal", async () => {
      const { contract, reporter } = await deploy();
      await expect(contract.getRecord(id(FIXTURE.a)))
        .to.be.revertedWithCustomError(contract, "UnknownEvent")
        .withArgs(id(FIXTURE.a));
      await expect(contract.getVersion(id(FIXTURE.a), 1))
        .to.be.revertedWithCustomError(contract, "UnknownEvent")
        .withArgs(id(FIXTURE.a));
      await expect(contract.versionCount(id(FIXTURE.a)))
        .to.be.revertedWithCustomError(contract, "UnknownEvent")
        .withArgs(id(FIXTURE.a));

      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 0, FIXTURE.docA)
      ).wait();
      expect(await contract.versionCount(id(FIXTURE.a))).to.equal(1);
      await expect(contract.getVersion(id(FIXTURE.a), 2))
        .to.be.revertedWithCustomError(contract, "UnknownEvent")
        .withArgs(id(FIXTURE.a));
      expect(await contract.eventCount()).to.equal(1);
      expect(await contract.eventIdAt(0)).to.equal(id(FIXTURE.a));
    });
  });

  describe("F6: flagsOf", () => {
    it("bitmask dapat menampung dua flag sekaligus", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 3, FIXTURE.docA)
      ).wait();
      await (await contract.connect(verifier).attest(id(FIXTURE.a), 1, FIXTURE.evidence)).wait();
      await (
        await contract
          .connect(reporter)
          .amendRecord(id(FIXTURE.a), FIXTURE.docAmended, 2, "flag dua")
      ).wait();
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(3);
    });
  });

  describe("F7: verifyDocument", () => {
    it("benar untuk versi terbaru, salah untuk hash lain, versi lama, dan event tidak dikenal", async () => {
      const { contract, reporter } = await deploy();
      expect(await contract.verifyDocument(id(FIXTURE.a), FIXTURE.docA)).to.equal(false);
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 0, FIXTURE.docA)
      ).wait();
      expect(await contract.verifyDocument(id(FIXTURE.a), FIXTURE.docA)).to.equal(true);
      expect(await contract.verifyDocument(id(FIXTURE.a), FIXTURE.docB)).to.equal(false);
      await (
        await contract.connect(reporter).amendRecord(id(FIXTURE.a), FIXTURE.docAmended, 0, "update")
      ).wait();
      expect(await contract.verifyDocument(id(FIXTURE.a), FIXTURE.docAmended)).to.equal(true);
      expect(await contract.verifyDocument(id(FIXTURE.a), FIXTURE.docA)).to.equal(false);
    });
  });

  describe("Skenario S1-S4", () => {
    it("S1: submit dan attest oleh akun berbeda diterima tanpa flag", async () => {
      const { contract, reporter, verifier, outsider } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 2, 0, 0, FIXTURE.docA)
      ).wait();
      await (await contract.connect(verifier).attest(id(FIXTURE.a), 1, FIXTURE.evidence)).wait();
      expect(await contract.flagsOf(id(FIXTURE.a))).to.equal(0);
      expect(outsider.address).to.not.equal(reporter.address);
    });

    it("S2: WaterDelivered tanpa attest berflag NO_FIELD_EVIDENCE", async () => {
      const { contract, reporter } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.b), 3502, 2, 0, 3, FIXTURE.docB)
      ).wait();
      expect(await contract.flagsOf(id(FIXTURE.b))).to.equal(1);
    });

    it("S3: docHash event pertama dipakai event kedua ditolak", async () => {
      const { contract, reporter } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await expect(
        contract.connect(reporter).submitRecord(id(FIXTURE.c), 3503, 1, 0, 0, FIXTURE.docA),
      )
        .to.be.revertedWithCustomError(contract, "DocumentAlreadyUsed")
        .withArgs(id(FIXTURE.a));
    });

    it("S4a: edit angka di JSON off-chain membuat verifyDocument false", async () => {
      const { contract, reporter } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.d), 3504, 2, 0, 3, FIXTURE.docD)
      ).wait();
      expect(await contract.verifyDocument(id(FIXTURE.d), FIXTURE.docD)).to.equal(true);
      expect(await contract.verifyDocument(id(FIXTURE.d), h("TEST-DOC-D-ANGKA-DIUBAH"))).to.equal(
        false,
      );
    });

    it("S4b: amend setelah attest berflag AMENDED_AFTER_ATTESTATION, versi lama tetap ada", async () => {
      const { contract, reporter, verifier } = await deploy();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.d), 3504, 2, 0, 3, FIXTURE.docD)
      ).wait();
      await (await contract.connect(verifier).attest(id(FIXTURE.d), 1, FIXTURE.evidence)).wait();
      await (
        await contract
          .connect(reporter)
          .amendRecord(id(FIXTURE.d), FIXTURE.docAmended, 3, "koreksi")
      ).wait();
      expect(((await contract.flagsOf(id(FIXTURE.d))) & 2n) === 2n).to.equal(true);
      expect((await contract.getVersion(id(FIXTURE.d), 1)).docHash).to.equal(FIXTURE.docD);
      expect((await contract.getVersion(id(FIXTURE.d), 2)).docHash).to.equal(FIXTURE.docAmended);
      expect(await contract.versionCount(id(FIXTURE.d))).to.equal(2);
    });
  });

  describe("Peran tambahan", () => {
    it("reporter mengattest catatannya sendiri ditolak, verifier tanpa peran juga ditolak", async () => {
      const { contract, reporter, outsider } = await deploy();
      await (await contract.grantVerifier(reporter.address)).wait();
      await (
        await contract.connect(reporter).submitRecord(id(FIXTURE.a), 3501, 1, 0, 0, FIXTURE.docA)
      ).wait();
      await expect(
        contract.connect(reporter).attest(id(FIXTURE.a), 1, FIXTURE.evidence),
      ).to.be.revertedWithCustomError(contract, "SelfAttestation");
      await expect(contract.connect(outsider).attest(id(FIXTURE.a), 1, FIXTURE.evidence)).to.be
        .reverted;
    });
  });
});

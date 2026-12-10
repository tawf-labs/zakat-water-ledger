// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @title ZakatWaterLedger
/// @notice Append-only ledger untuk kegiatan air bersih zakat. Reporter mengirim hash dokumen
///         off-chain, verifier menandatangani bukti lapangan. Dua lapis catatan dipakai untuk
///         mendeteksi pelanggaran integritas laporan publik.
contract ZakatWaterLedger is AccessControl {
    bytes32 public constant REPORTER_ROLE = keccak256("REPORTER_ROLE");
    bytes32 public constant VERIFIER_ROLE = keccak256("VERIFIER_ROLE");

    uint8 public constant FLAG_NO_FIELD_EVIDENCE = 1;
    uint8 public constant FLAG_AMENDED_AFTER_ATTESTATION = 2;

    enum ActivityStatus {
        Planned,
        FundsTransferred,
        FacilityInstalled,
        WaterDelivered
    }

    struct Version {
        bytes32 docHash;
        ActivityStatus activityStatus;
        bytes32 evidenceHash;
        address reporter;
        address verifier;
        uint64 timestamp;
        uint32 version;
        uint8 flags;
        string reason;
    }

    struct LedgerRecord {
        uint16 districtCode;
        uint8 hazardClass;
        uint8 bmkgStatus;
        Version[] versions;
    }

    mapping(bytes32 => LedgerRecord) private _records;
    mapping(bytes32 => bytes32) private _docHashOwner;
    bytes32[] private _eventIds;

    event RecordSubmitted(bytes32 indexed eventId, uint32 version, address indexed actor);
    event RecordAttested(bytes32 indexed eventId, uint32 version, address indexed actor);
    event RecordAmended(bytes32 indexed eventId, uint32 version, address indexed actor);
    event RecordFlagged(bytes32 indexed eventId, uint32 version, address indexed actor, uint8 flags);

    error EventAlreadyExists(bytes32 eventId);
    error DocumentAlreadyUsed(bytes32 otherEventId);
    error EmptyDocHash();
    error EmptyEvidence();
    error SelfAttestation();
    error UnknownEvent(bytes32 eventId);

    constructor() {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    // F1: Admin memberi peran. Admin adalah DEFAULT_ADMIN_ROLE dari OpenZeppelin AccessControl.
    function grantReporter(address account) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _grantRole(REPORTER_ROLE, account);
    }

    function grantVerifier(address account) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _grantRole(VERIFIER_ROLE, account);
    }

    /// @notice F2: membuat event baru, selalu versi 1.
    function submitRecord(
        bytes32 eventId,
        uint16 districtCode,
        uint8 hazardClass,
        uint8 bmkgStatus,
        ActivityStatus activityStatus,
        bytes32 docHash
    ) external onlyRole(REPORTER_ROLE) {
        if (docHash == bytes32(0)) {
            revert EmptyDocHash();
        }
        if (_records[eventId].versions.length != 0) {
            revert EventAlreadyExists(eventId);
        }
        bytes32 owner = _docHashOwner[docHash];
        if (owner != bytes32(0) && owner != eventId) {
            revert DocumentAlreadyUsed(owner);
        }

        _docHashOwner[docHash] = eventId;
        _eventIds.push(eventId);

        LedgerRecord storage record = _records[eventId];
        record.districtCode = districtCode;
        record.hazardClass = hazardClass;
        record.bmkgStatus = bmkgStatus;

        Version storage version = record.versions.push();
        version.docHash = docHash;
        version.activityStatus = activityStatus;
        version.reporter = msg.sender;
        version.timestamp = uint64(block.timestamp);
        version.version = 1;
        if (_needsFieldEvidence(activityStatus)) {
            version.flags |= FLAG_NO_FIELD_EVIDENCE;
        }

        emit RecordSubmitted(eventId, 1, msg.sender);
        if (version.flags != 0) {
            emit RecordFlagged(eventId, 1, msg.sender, version.flags);
        }
    }

    /// @notice F3: verifier menandatangani bukti lapangan untuk versi tertentu, termasuk versi lama.
    ///         Attestasi menghapus NO_FIELD_EVIDENCE pada versi yang ditandatangani saja.
    function attest(bytes32 eventId, uint32 versionNumber, bytes32 evidenceHash)
        external
        onlyRole(VERIFIER_ROLE)
    {
        if (evidenceHash == bytes32(0)) {
            revert EmptyEvidence();
        }
        Version storage version = _version(eventId, versionNumber);
        if (version.reporter == msg.sender) {
            revert SelfAttestation();
        }

        version.evidenceHash = evidenceHash;
        version.verifier = msg.sender;
        if (version.flags & FLAG_NO_FIELD_EVIDENCE != 0) {
            version.flags &= ~FLAG_NO_FIELD_EVIDENCE;
            emit RecordFlagged(eventId, versionNumber, msg.sender, version.flags);
        }
        emit RecordAttested(eventId, versionNumber, msg.sender);
    }

    /// @notice F4: menambah versi baru. Versi lama tidak pernah diubah atau dihapus.
    function amendRecord(
        bytes32 eventId,
        bytes32 newDocHash,
        ActivityStatus newActivityStatus,
        string calldata reason
    ) external onlyRole(REPORTER_ROLE) {
        if (newDocHash == bytes32(0)) {
            revert EmptyDocHash();
        }
        LedgerRecord storage record = _records[eventId];
        uint256 length = record.versions.length;
        if (length == 0) {
            revert UnknownEvent(eventId);
        }
        bytes32 owner = _docHashOwner[newDocHash];
        if (owner != bytes32(0) && owner != eventId) {
            revert DocumentAlreadyUsed(owner);
        }

        Version storage previous = record.versions[length - 1];
        uint32 nextNumber = previous.version + 1;
        _docHashOwner[newDocHash] = eventId;

        Version storage version = record.versions.push();
        version.docHash = newDocHash;
        version.activityStatus = newActivityStatus;
        version.reporter = msg.sender;
        version.timestamp = uint64(block.timestamp);
        version.version = nextNumber;
        version.reason = reason;
        if (previous.evidenceHash != bytes32(0)) {
            version.flags |= FLAG_AMENDED_AFTER_ATTESTATION;
        }
        if (_needsFieldEvidence(newActivityStatus)) {
            version.flags |= FLAG_NO_FIELD_EVIDENCE;
        }

        emit RecordAmended(eventId, nextNumber, msg.sender);
        if (version.flags != 0) {
            emit RecordFlagged(eventId, nextNumber, msg.sender, version.flags);
        }
    }

    /// @notice F5: ringkasan event. Revert UnknownEvent jika event belum ada.
    function getRecord(bytes32 eventId)
        external
        view
        returns (
            uint16 districtCode,
            uint8 hazardClass,
            uint8 bmkgStatus,
            uint32 count,
            bytes32 latestDocHash,
            ActivityStatus latestActivityStatus
        )
    {
        LedgerRecord storage record = _records[eventId];
        uint256 length = record.versions.length;
        if (length == 0) {
            revert UnknownEvent(eventId);
        }
        Version storage latest = record.versions[length - 1];
        return (
            record.districtCode,
            record.hazardClass,
            record.bmkgStatus,
            uint32(length),
            latest.docHash,
            latest.activityStatus
        );
    }

    function getVersion(bytes32 eventId, uint32 versionNumber) external view returns (Version memory) {
        return _version(eventId, versionNumber);
    }

    function versionCount(bytes32 eventId) external view returns (uint32) {
        uint256 length = _records[eventId].versions.length;
        if (length == 0) {
            revert UnknownEvent(eventId);
        }
        return uint32(length);
    }

    function eventCount() external view returns (uint256) {
        return _eventIds.length;
    }

    function eventIdAt(uint256 index) external view returns (bytes32) {
        return _eventIds[index];
    }

    /// @notice F6: bitmask flag pada versi terbaru.
    function flagsOf(bytes32 eventId) external view returns (uint8) {
        LedgerRecord storage record = _records[eventId];
        uint256 length = record.versions.length;
        if (length == 0) {
            revert UnknownEvent(eventId);
        }
        return record.versions[length - 1].flags;
    }

    /// @notice F7: benar hanya jika docHash cocok dengan versi terbaru. Event tidak dikenal -> false.
    function verifyDocument(bytes32 eventId, bytes32 docHash) external view returns (bool) {
        LedgerRecord storage record = _records[eventId];
        uint256 length = record.versions.length;
        if (length == 0) {
            return false;
        }
        return record.versions[length - 1].docHash == docHash;
    }

    function _version(bytes32 eventId, uint32 versionNumber) internal view returns (Version storage) {
        LedgerRecord storage record = _records[eventId];
        uint256 length = record.versions.length;
        if (length == 0 || versionNumber == 0 || versionNumber > length) {
            revert UnknownEvent(eventId);
        }
        return record.versions[versionNumber - 1];
    }

    function _needsFieldEvidence(ActivityStatus status) internal pure returns (bool) {
        return status == ActivityStatus.WaterDelivered || status == ActivityStatus.FacilityInstalled;
    }
}

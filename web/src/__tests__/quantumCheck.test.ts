import { describe, expect, test } from "bun:test";
import {
  buildExposureCheckUrl,
  buildExposureShareUrl,
  classifyWalletExposure,
  ensNamehash,
  isEip7702Code,
  parseCheckInput,
} from "../lib/quantumCheck";

describe("quantum exposure checker", () => {
  test("parses checksummed addresses, ENS names, and rejects malformed inputs", () => {
    const parsedAddr = parseCheckInput("  0xd8da6bf26964af9d7eed9e03e53415d37aa96045  ");
    expect(parsedAddr).toEqual({
      kind: "address",
      address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    });
    expect(parseCheckInput("Vitalik.ETH")).toEqual({ kind: "ens", name: "vitalik.eth" });
    expect(parseCheckInput("not-an-address")).toEqual({ kind: "invalid" });
    expect(parseCheckInput("0x1234")).toEqual({ kind: "invalid" });
  });

  test("computes EIP-137 ENS namehash accurately", () => {
    expect(ensNamehash("eth")).toBe(
      "0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae",
    );
    expect(ensNamehash("vitalik.eth")).toBe(
      "0xee6c4522aab0003e8d14cd40a6af439055fd2577951148c14b6cea9a53475835",
    );
  });

  test("flags EOA as exposed when either Ethereum or Base has outgoing txs", () => {
    const ethOnly = classifyWalletExposure({
      ethNonce: 1,
      baseNonce: 0,
      ethCode: "0x",
      baseCode: "0x",
      isPulseMiner: false,
    });
    expect(ethOnly.status).toBe("exposed");
    expect(ethOnly.totalOutgoingTxs).toBe(1);

    const baseOnly = classifyWalletExposure({
      ethNonce: 0,
      baseNonce: 4,
      ethCode: "0x",
      baseCode: "0x",
      isPulseMiner: true,
    });
    expect(baseOnly.status).toBe("exposed");
    expect(baseOnly.totalOutgoingTxs).toBe(4);
  });

  test("flags EIP-7702 delegated EOAs as exposed even with 0 nonce", () => {
    const delegated = "0xef01001111111111111111111111111111111111111111";
    expect(isEip7702Code(delegated)).toBe(true);
    const out = classifyWalletExposure({
      ethNonce: 0,
      baseNonce: 0,
      ethCode: "0x",
      baseCode: delegated,
      isPulseMiner: false,
    });
    expect(out.status).toBe("exposed");
    expect(out.baseEip7702).toBe(true);
    expect(out.baseIsContract).toBe(false);
  });

  test("classifies fresh zero-nonce EOAs as hidden and contracts accurately", () => {
    const hidden = classifyWalletExposure({
      ethNonce: 0,
      baseNonce: 0,
      ethCode: "0x",
      baseCode: "0x",
      isPulseMiner: false,
    });
    expect(hidden.status).toBe("hidden");

    const contract = classifyWalletExposure({
      ethNonce: 0,
      baseNonce: 3,
      ethCode: "0x",
      baseCode: "0x6080604052",
      isPulseMiner: false,
    });
    expect(contract.status).toBe("contract");
    expect(contract.baseIsContract).toBe(true);
    expect(contract.totalOutgoingTxs).toBe(0);
  });

  test("builds share URLs without $PULSE cashtag hijack", () => {
    const shareUrl = buildExposureShareUrl({
      address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
      ensName: "vitalik.eth",
      ethNonce: 1200,
      baseNonce: 5,
      ethCode: "0x",
      baseCode: "0x",
      isPulseMiner: false,
      status: "exposed",
      ethEip7702: false,
      baseEip7702: false,
      ethIsContract: false,
      baseIsContract: false,
      totalOutgoingTxs: 1205,
    });
    const decoded = decodeURIComponent(shareUrl);
    expect(decoded).toContain("vitalik.eth");
    expect(decoded).toContain("https://pulse256.xyz/#check");
    expect(decoded).not.toContain("$PULSE");
    expect(buildExposureCheckUrl("vitalik.eth")).toBe(
      "https://pulse256.xyz/?check=vitalik.eth#check",
    );
  });
});

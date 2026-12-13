// Deploy OrtaqQor to a local Hardhat node for manual browser testing.
// Usage: npx hardhat node --port 8545 --chain-id 11155111
//        node scripts/deploy-local.mjs
import fs from "node:fs";
import { JsonRpcProvider, ContractFactory } from "ethers";

const RPC_URL = process.env.RPC_URL || "http://127.0.0.1:8545";
const CHAIN_ID = 11155111;

const provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true });
const artifact = JSON.parse(
  fs.readFileSync(
    new URL("../artifacts/contracts/OrtaqQor.sol/OrtaqQor.json", import.meta.url),
    "utf8"
  )
);

const signers = await provider.listAccounts();
const members = signers.slice(0, 3).map((signer) => signer.address);

const factory = new ContractFactory(artifact.abi, artifact.bytecode, signers[0]);
const contract = await factory.deploy(members);
await contract.waitForDeployment();

console.log("RPC:      " + RPC_URL);
console.log("Chain ID: " + CHAIN_ID);
console.log("Admin:    " + members[0]);
console.log("Contract: " + (await contract.getAddress()));
console.log("Members:  " + members.join(", "));

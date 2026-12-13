import fs from "node:fs";
import { JsonRpcProvider, ContractFactory } from "ethers";
const provider = new JsonRpcProvider("http://127.0.0.1:8545", 11155111, { staticNetwork: true });
const artifact = JSON.parse(fs.readFileSync(new URL("../artifacts/contracts/Helpers.sol/RejectingReceiver.json", import.meta.url), "utf8"));
const factory = new ContractFactory(artifact.abi, artifact.bytecode, await provider.getSigner(0));
const c = await factory.deploy();
await c.waitForDeployment();
console.log(await c.getAddress());

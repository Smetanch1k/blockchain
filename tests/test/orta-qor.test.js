import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { network } from "hardhat";

let ethers;

const DURATION = 3600;
const ETH = (value) => ethers.parseEther(value);
const Status = { Open: 0n, Executed: 1n, Canceled: 2n, Expired: 3n };

async function deployment(memberIndexes) {
  const connection = await network.create();
  ethers = connection.ethers;

  const signers = await ethers.getSigners();
  const [alice, bob, carol, dave, erin] = signers;
  const chosen = memberIndexes ? memberIndexes.map((index) => signers[index]) : [alice, bob, carol];

  const factory = await ethers.getContractFactory("OrtaqQor");
  const qor = await factory.deploy(chosen.map((signer) => signer.address));
  await qor.waitForDeployment();

  return { qor, alice, bob, carol, dave, erin };
}

async function increaseTime(seconds) {
  await ethers.provider.send("evm_increaseTime", [seconds]);
  await ethers.provider.send("evm_mine", []);
}

describe("OrtaqQor", () => {
  it("настраивает админа, участников и порог", async () => {
    const { qor, alice, bob, carol } = await deployment();

    assert.equal(await qor.admin(), alice.address);
    assert.equal(await qor.memberCount(), 3n);
    assert.equal(await qor.votesNeeded(), 2n);

    for (const member of [alice, bob, carol]) {
      assert.equal(await qor.isMember(member.address), true);
      assert.ok((await qor.memberSince(member.address)) > 0n);
    }

    const members = await qor.getMembers();
    assert.deepEqual([...members], [alice.address, bob.address, carol.address]);
    assert.ok((await qor.deployedBlock()) > 0n);
  });

  it("админ добавляет, удаляет участников и передаёт админку", async () => {
    const { qor, alice, bob, carol, dave } = await deployment();

    await qor.connect(alice).addMember(dave.address);
    assert.equal(await qor.memberCount(), 4n);
    assert.equal(await qor.votesNeeded(), 3n);
    assert.equal(await qor.isMember(dave.address), true);
    assert.ok((await qor.memberSince(dave.address)) > 0n);

    await assert.rejects(
      qor.connect(bob).addMember(carol.address),
      /Not admin/
    );
    await assert.rejects(qor.connect(alice).addMember(dave.address), /Already member/);
    await assert.rejects(
      qor.connect(alice).addMember(ethers.ZeroAddress),
      /Zero address/
    );

    await qor.connect(alice).removeMember(dave.address);
    assert.equal(await qor.memberCount(), 3n);
    assert.equal(await qor.isMember(dave.address), false);
    await assert.rejects(
      qor.connect(alice).removeMember(dave.address),
      /Not a member/
    );

    await qor.connect(alice).transferAdmin(bob.address);
    assert.equal(await qor.admin(), bob.address);
    await assert.rejects(
      qor.connect(alice).addMember(dave.address),
      /Not admin/
    );
    await qor.connect(bob).addMember(dave.address);
    assert.equal(await qor.isMember(dave.address), true);

    const added = await qor.queryFilter(qor.filters.MemberAdded());
    assert.equal(added.length, 2);
    assert.equal(added[0].args.member, dave.address);

    const removed = await qor.queryFilter(qor.filters.MemberRemoved());
    assert.equal(removed.length, 1);

    const admins = await qor.queryFilter(qor.filters.AdminChanged());
    assert.equal(admins.length, 2); // конструктор + передача
    assert.equal(admins[1].args.newAdmin, bob.address);
  });

  it("не позволяет удалить последнего участника", async () => {
    const { qor, alice } = await deployment([0]);
    await assert.rejects(
      qor.connect(alice).removeMember(alice.address),
      /Last member/
    );
  });

  it("новый участник не может голосовать по старым заявкам", async () => {
    const { qor, alice, bob, carol, dave } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "purpose", DURATION);

    assert.equal(await qor.votesNeededFor(0), 2n);

    await qor.connect(alice).addMember(dave.address);
    assert.equal(await qor.votesNeeded(), 3n);
    assert.equal(await qor.votesNeededFor(0), 2n);

    await assert.rejects(
      qor.connect(dave).vote(0, true),
      /Joined after request/
    );

    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "purpose2", DURATION);
    assert.equal(await qor.votesNeededFor(1), 3n);
  });

  it("принимает взносы только от участников", async () => {
    const { qor, alice, bob, dave } = await deployment();

    await assert.rejects(
      qor.connect(dave).deposit({ value: ETH("1") }),
      /Not a member/
    );
    await assert.rejects(qor.connect(alice).deposit({ value: 0n }), /Zero deposit/);

    await qor.connect(alice).deposit({ value: ETH("0.4") });
    await qor.connect(bob).deposit({ value: ETH("0.6") });

    assert.equal(await qor.deposited(alice.address), ETH("0.4"));
    assert.equal(await qor.deposited(bob.address), ETH("0.6"));
    assert.equal(await qor.totalDeposited(), ETH("1"));
    assert.equal(await ethers.provider.getBalance(await qor.getAddress()), ETH("1"));

    const events = await qor.queryFilter(qor.filters.Deposit());
    assert.equal(events.length, 2);
    assert.equal(events[0].args.member, alice.address);
    assert.equal(events[0].args.amount, ETH("0.4"));
  });

  it("проверяет параметры заявки и сохраняет снимок участников", async () => {
    const { qor, alice, bob, dave } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });

    await assert.rejects(
      qor.connect(dave).createRequest(ETH("0.1"), bob.address, "x", DURATION),
      /Not a member/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(0n, bob.address, "x", DURATION),
      /Zero amount/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(ETH("2"), bob.address, "x", DURATION),
      /Not enough funds/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(ETH("0.1"), ethers.ZeroAddress, "x", DURATION),
      /Zero recipient/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(ETH("0.1"), await qor.getAddress(), "x", DURATION),
      /Recipient is contract/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(ETH("0.1"), bob.address, "", DURATION),
      /Empty purpose/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(ETH("0.1"), bob.address, "x", 30),
      /Bad duration/
    );
    await assert.rejects(
      qor.connect(alice).createRequest(ETH("0.1"), bob.address, "x", 31 * 24 * 3600),
      /Bad duration/
    );

    const block = await ethers.provider.getBlock("latest");
    const tx = await qor
      .connect(alice)
      .createRequest(ETH("0.25"), bob.address, "oq1:encrypted", DURATION);
    await tx.wait();

    const r = await qor.getRequest(0);
    assert.equal(r.id, 0n);
    assert.equal(r.amount, ETH("0.25"));
    assert.equal(r.recipient, bob.address);
    assert.equal(r.proposer, alice.address);
    assert.equal(r.purpose, "oq1:encrypted");
    assert.equal(r.status, Status.Open);
    assert.equal(r.votesFor, 0n);
    assert.equal(r.votesAgainst, 0n);
    assert.equal(r.memberCountSnapshot, 3n);
    assert.equal(r.duration, BigInt(DURATION));
    assert.ok(r.deadline >= BigInt(block.timestamp + DURATION));
    assert.equal(await qor.requestsCount(), 1n);

    const events = await qor.queryFilter(qor.filters.RequestCreated());
    assert.equal(events.length, 1);
    assert.equal(events[0].args.deadline, r.deadline);
  });

  it("учитывает голоса «за» и «против», один голос на участника", async () => {
    const { qor, alice, bob, carol, dave } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "x", DURATION);

    await assert.rejects(
      qor.connect(dave).vote(0, true),
      /Not a member/
    );

    await qor.connect(alice).vote(0, true);
    assert.equal(await qor.getVote(0, alice.address), 1n);
    assert.equal(await qor.hasVoted(0, alice.address), true);
    await assert.rejects(
      qor.connect(alice).vote(0, false),
      /Already voted/
    );

    await qor.connect(bob).vote(0, false);
    assert.equal(await qor.getVote(0, bob.address), 2n);

    await qor.connect(carol).vote(0, true);

    const r = await qor.getRequest(0);
    assert.equal(r.votesFor, 2n);
    assert.equal(r.votesAgainst, 1n);
    assert.equal(await qor.isApproved(0), true);

    const events = await qor.queryFilter(qor.filters.Voted());
    assert.equal(events.length, 3);
    assert.equal(events[0].args.support, true);
    assert.equal(events[0].args.votesFor, 1n);
    assert.equal(events[1].args.support, false);
    assert.equal(events[1].args.votesAgainst, 1n);
  });

  it("закрывает голосование после дедлайна", async () => {
    const { qor, alice, bob } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "x", DURATION);

    await increaseTime(DURATION + 1);

    await assert.rejects(qor.connect(alice).vote(0, true), /Voting ended/);
  });

  it("исполняет заявку только автор или админ", async () => {
    const { qor, alice, bob, carol, dave } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.3"), dave.address, "x", DURATION);

    await qor.connect(alice).vote(0, true);
    await qor.connect(bob).vote(0, true);
    await qor.connect(carol).vote(0, false);

    assert.equal(await qor.canExecute(0), true);
    await assert.rejects(
      qor.connect(bob).execute(0),
      /Not proposer or admin/
    );

    const before = await ethers.provider.getBalance(dave.address);
    await qor.connect(alice).execute(0);
    const after = await ethers.provider.getBalance(dave.address);

    assert.equal(after - before, ETH("0.3"));
    assert.equal(await ethers.provider.getBalance(await qor.getAddress()), ETH("0.7"));
    assert.equal((await qor.getRequest(0)).status, Status.Executed);
    assert.equal(await qor.canExecute(0), false);

    await assert.rejects(qor.connect(alice).execute(0), /Not open/);

    const events = await qor.queryFilter(qor.filters.Executed());
    assert.equal(events.length, 1);
    assert.equal(events[0].args.amount, ETH("0.3"));
  });

  it("админ может исполнить заявку, даже если он не участник", async () => {
    const { qor, alice, bob, carol, dave } = await deployment([1, 2]);
    await qor.connect(bob).deposit({ value: ETH("1") });
    await qor.connect(bob).createRequest(ETH("0.2"), dave.address, "x", DURATION);

    await qor.connect(bob).vote(0, true);
    await qor.connect(carol).vote(0, true);

    await qor.connect(alice).execute(0);
    assert.equal((await qor.getRequest(0)).status, Status.Executed);
  });

  it("автор может отменить только до одобрения, админ — в любой момент", async () => {
    const { qor, alice, bob, carol } = await deployment([1, 2]);
    await qor.connect(bob).deposit({ value: ETH("1") });
    await qor.connect(bob).createRequest(ETH("0.2"), carol.address, "x", DURATION);

    await assert.rejects(
      qor.connect(carol).cancelRequest(0),
      /Not proposer or admin/
    );

    // До одобрения автор может отменить сам.
    await qor.connect(bob).cancelRequest(0);
    assert.equal((await qor.getRequest(0)).status, Status.Canceled);
    await assert.rejects(qor.connect(bob).vote(0, true), /Not open/);
    await assert.rejects(qor.connect(bob).execute(0), /Not open/);

    // После одобрения автор уже не может, а админ может.
    await qor.connect(bob).createRequest(ETH("0.2"), carol.address, "y", DURATION);
    await qor.connect(bob).vote(1, true);
    await qor.connect(carol).vote(1, true);
    await assert.rejects(
      qor.connect(bob).cancelRequest(1),
      /Approved: admin only/
    );

    await qor.connect(alice).cancelRequest(1);
    assert.equal((await qor.getRequest(1)).status, Status.Canceled);

    const events = await qor.queryFilter(qor.filters.RequestCanceled());
    assert.equal(events.length, 2);
  });

  it("смена получателя сбрасывает голоса и запускает новый раунд", async () => {
    const { qor, alice, bob, carol, dave } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "x", DURATION);

    await qor.connect(alice).vote(0, true);
    await qor.connect(carol).vote(0, true);
    assert.equal(await qor.isApproved(0), true);

    await assert.rejects(
      qor.connect(bob).changeRecipient(0, dave.address),
      /Not proposer or admin/
    );
    await assert.rejects(
      qor.connect(alice).changeRecipient(0, bob.address),
      /Same recipient/
    );

    const old = await qor.getRequest(0);
    await qor.connect(alice).changeRecipient(0, dave.address);
    const changed = await qor.getRequest(0);

    assert.equal(changed.recipient, dave.address);
    assert.equal(changed.votesFor, 0n);
    assert.equal(changed.votesAgainst, 0n);
    assert.equal(changed.round, 2n);
    assert.equal(await qor.getVote(0, alice.address), 0n);
    assert.equal(await qor.hasVoted(0, alice.address), false);
    assert.ok(changed.deadline >= old.deadline);

    const events = await qor.queryFilter(qor.filters.RecipientChanged());
    assert.equal(events.length, 1);
    assert.equal(events[0].args.oldRecipient, bob.address);
    assert.equal(events[0].args.newRecipient, dave.address);

    await qor.connect(alice).vote(0, true);
    await qor.connect(carol).vote(0, true);
    const before = await ethers.provider.getBalance(dave.address);
    await qor.connect(alice).execute(0);
    const after = await ethers.provider.getBalance(dave.address);
    assert.equal(after - before, ETH("0.2"));
  });

  it("позволяет исправить получателя, который не принимает ETH", async () => {
    const { qor, alice, bob, carol, dave } = await deployment();
    const Rejecting = await ethers.getContractFactory("RejectingReceiver");
    const rejecting = await Rejecting.deploy();
    await rejecting.waitForDeployment();
    const rejectingAddress = await rejecting.getAddress();

    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.2"), rejectingAddress, "x", DURATION);

    await qor.connect(alice).vote(0, true);
    await qor.connect(carol).vote(0, true);

    await assert.rejects(qor.connect(alice).execute(0), /Transfer failed/);
    assert.equal((await qor.getRequest(0)).status, Status.Open);

    await qor.connect(alice).changeRecipient(0, dave.address);
    await qor.connect(alice).vote(0, true);
    await qor.connect(carol).vote(0, true);

    const before = await ethers.provider.getBalance(dave.address);
    await qor.connect(alice).execute(0);
    const after = await ethers.provider.getBalance(dave.address);
    assert.equal(after - before, ETH("0.2"));
  });

  it("закрывает просроченную заявку без кворума", async () => {
    const { qor, alice, bob, dave } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "x", DURATION);

    await assert.rejects(qor.connect(alice).expire(0), /Deadline not passed/);

    await increaseTime(DURATION + 1);
    await assert.rejects(qor.connect(dave).expire(0), /Not a member/);
    await qor.connect(alice).expire(0);

    assert.equal((await qor.getRequest(0)).status, Status.Expired);
    await assert.rejects(qor.connect(alice).vote(0, true), /Not open/);
    await assert.rejects(qor.connect(alice).execute(0), /Not open/);

    const events = await qor.queryFilter(qor.filters.RequestExpired());
    assert.equal(events.length, 1);

    // Одобренную заявку нельзя «просрочить».
    await qor.connect(alice).createRequest(ETH("0.2"), bob.address, "y", DURATION);
    await qor.connect(alice).vote(1, true);
    await qor.connect(bob).vote(1, true);
    await increaseTime(DURATION + 1);
    await assert.rejects(qor.connect(alice).expire(1), /Approved/);
    await qor.connect(alice).execute(1);
    assert.equal((await qor.getRequest(1)).status, Status.Executed);
  });

  it("не даёт исполнить заявку при нехватке ETH", async () => {
    const { qor, alice, bob, carol } = await deployment();
    await qor.connect(alice).deposit({ value: ETH("1") });
    await qor.connect(alice).createRequest(ETH("0.9"), bob.address, "big", DURATION);
    await qor.connect(alice).createRequest(ETH("0.5"), bob.address, "small", DURATION);

    await qor.connect(alice).vote(0, true);
    await qor.connect(carol).vote(0, true);

    await qor.connect(alice).vote(1, true);
    await qor.connect(carol).vote(1, true);
    await qor.connect(alice).execute(1);

    await assert.rejects(qor.connect(alice).execute(0), /Not enough funds/);
    assert.equal((await qor.getRequest(0)).status, Status.Open);
  });

  it("удалённый автор теряет право управлять заявкой", async () => {
    const { qor, alice, bob, carol, dave } = await deployment([1, 2]);

    await qor.connect(bob).deposit({ value: ETH("1") });
    await qor.connect(bob).createRequest(ETH("0.2"), dave.address, "x", DURATION);
    await qor.connect(bob).vote(0, true);
    await qor.connect(carol).vote(0, true);

    await qor.connect(alice).removeMember(bob.address);

    await assert.rejects(
      qor.connect(bob).execute(0),
      /Not proposer or admin/
    );

    await qor.connect(alice).execute(0);
    assert.equal((await qor.getRequest(0)).status, Status.Executed);
  });

  it("блокирует reentrancy при выплате", async () => {
    const connection = await network.create();
    const e = connection.ethers;
    const [alice, bob] = await e.getSigners();

    const Member = await e.getContractFactory("ReentrantMember");
    const attacker = await Member.deploy();
    await attacker.waitForDeployment();
    const attackerAddress = await attacker.getAddress();

    const Factory = await e.getContractFactory("OrtaqQor");
    const qor = await Factory.deploy([alice.address, bob.address, attackerAddress]);
    await qor.waitForDeployment();
    const qorAddress = await qor.getAddress();

    await attacker.connect(alice).depositTo(qorAddress, { value: e.parseEther("1") });
    await attacker
      .connect(alice)
      .createOn(qorAddress, e.parseEther("0.4"), attackerAddress, "Атака", DURATION);
    await attacker.connect(alice).setAttack(qorAddress, 0);

    await qor.connect(alice).vote(0, true);
    await qor.connect(bob).vote(0, true);

    const before = await e.provider.getBalance(attackerAddress);
    await attacker.connect(alice).executeOn(qorAddress, 0);
    const after = await e.provider.getBalance(attackerAddress);

    assert.equal(after - before, e.parseEther("0.4"));
    assert.equal(await attacker.received(), e.parseEther("0.4"));
    assert.equal(await attacker.attacked(), true);
    assert.equal((await qor.getRequest(0)).status, 1n);
    assert.equal(await e.provider.getBalance(qorAddress), e.parseEther("0.6"));
  });
});

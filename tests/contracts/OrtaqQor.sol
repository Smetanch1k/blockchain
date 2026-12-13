// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title OrtaqQor — общая касса группы
/// @notice Учебный контракт: участники вносят ETH, создают заявки на расход,
///         голосуют «за»/«против» и исполняют заявки после кворума.
///         Цель заявки передаётся уже зашифрованной на клиенте.
contract OrtaqQor {
    // ---------------------------------------------------------------------
    // Типы данных
    // ---------------------------------------------------------------------

    enum Status {
        Open,
        Executed,
        Canceled,
        Expired
    }

    struct Request {
        uint256 id;
        address payable recipient;
        uint256 amount;
        string purpose;              // зашифрованная строка (шифрует фронтенд)
        address proposer;
        uint256 votesFor;
        uint256 votesAgainst;
        uint256 memberCountSnapshot; // сколько участников было при создании
        uint256 createdAt;
        uint256 votingStartedAt;     // для проверки «кто имел право голоса»
        uint256 deadline;
        uint256 duration;
        uint256 round;               // номер раунда голосования
        Status status;
    }

    // ---------------------------------------------------------------------
    // Хранилище
    // ---------------------------------------------------------------------

    address public admin;
    address[] private _members;
    mapping(address => bool) public isMember;
    mapping(address => uint256) public memberSince;
    uint256 public memberCount;

    Request[] private _requests;
    mapping(uint256 => mapping(address => uint256)) private _votedRound;
    mapping(uint256 => mapping(address => uint8)) private _voteChoice; // 1 = за, 2 = против

    mapping(address => uint256) public deposited;
    uint256 public totalDeposited;

    uint256 public deployedBlock;
    uint256 public deployedAt;

    uint256 public constant MIN_VOTING_PERIOD = 1 minutes;
    uint256 public constant MAX_VOTING_PERIOD = 30 days;

    bool private _locked;

    // ---------------------------------------------------------------------
    // События
    // ---------------------------------------------------------------------

    event Deposit(address indexed member, uint256 amount, uint256 total);

    event RequestCreated(
        uint256 indexed id,
        address indexed proposer,
        address indexed recipient,
        uint256 amount,
        string purpose,
        uint256 deadline
    );

    event Voted(
        uint256 indexed id,
        address indexed voter,
        bool support,
        uint256 votesFor,
        uint256 votesAgainst
    );

    event Executed(uint256 indexed id, address indexed recipient, uint256 amount);
    event RequestCanceled(uint256 indexed id, address indexed by);
    event RequestExpired(uint256 indexed id, address indexed by);

    event RecipientChanged(
        uint256 indexed id,
        address indexed oldRecipient,
        address indexed newRecipient,
        uint256 newDeadline
    );

    event MemberAdded(address indexed member);
    event MemberRemoved(address indexed member);
    event AdminChanged(address indexed newAdmin);

    // ---------------------------------------------------------------------
    // Модификаторы
    // ---------------------------------------------------------------------

    modifier onlyMember() {
        require(isMember[msg.sender], "Not a member");
        _;
    }

    modifier onlyAdmin() {
        require(msg.sender == admin, "Not admin");
        _;
    }

    modifier onlyProposerOrAdmin(uint256 id) {
        Request storage r = _getRequest(id);
        // Автор сохраняет доступ, только пока он участник.
        // Если его удалили, заявкой управляет админ.
        require(
            (msg.sender == r.proposer && isMember[msg.sender]) || msg.sender == admin,
            "Not proposer or admin"
        );
        _;
    }

    /// @dev Пока выполняется execute, повторный вход заблокирован.
    modifier nonReentrant() {
        require(!_locked, "Reentrant call");
        _locked = true;
        _;
        _locked = false;
    }

    // ---------------------------------------------------------------------
    // Деплой
    // ---------------------------------------------------------------------

    /// @param members_ адреса участников. Создатель становится админом,
    ///        но участником автоматически не становится.
    constructor(address[] memory members_) {
        require(members_.length > 0, "No members");

        admin = msg.sender;

        for (uint256 i = 0; i < members_.length; i++) {
            address m = members_[i];
            require(m != address(0), "Zero address");
            require(!isMember[m], "Duplicate member");

            isMember[m] = true;
            memberSince[m] = block.timestamp;
            _members.push(m);
        }

        memberCount = members_.length;
        deployedBlock = block.number;
        deployedAt = block.timestamp;

        emit AdminChanged(msg.sender);
    }

    // ---------------------------------------------------------------------
    // Участники (только админ)
    // ---------------------------------------------------------------------

    function addMember(address member) external onlyAdmin {
        require(member != address(0), "Zero address");
        require(!isMember[member], "Already member");

        isMember[member] = true;
        memberSince[member] = block.timestamp;
        _members.push(member);
        memberCount += 1;

        emit MemberAdded(member);
    }

    function removeMember(address member) external onlyAdmin {
        require(isMember[member], "Not a member");
        require(memberCount > 1, "Last member");

        isMember[member] = false;
        delete memberSince[member];
        memberCount -= 1;

        for (uint256 i = 0; i < _members.length; i++) {
            if (_members[i] == member) {
                _members[i] = _members[_members.length - 1];
                _members.pop();
                break;
            }
        }

        emit MemberRemoved(member);
    }

    function transferAdmin(address newAdmin) external onlyAdmin {
        require(newAdmin != address(0), "Zero address");
        admin = newAdmin;
        emit AdminChanged(newAdmin);
    }

    // ---------------------------------------------------------------------
    // Действия участников
    // ---------------------------------------------------------------------

    function deposit() external payable onlyMember {
        require(msg.value > 0, "Zero deposit");

        deposited[msg.sender] += msg.value;
        totalDeposited += msg.value;

        emit Deposit(msg.sender, msg.value, address(this).balance);
    }

    /// @param duration сколько секунд длится голосование
    function createRequest(
        uint256 amount,
        address payable recipient,
        string calldata purpose,
        uint256 duration
    ) external onlyMember returns (uint256 id) {
        require(amount > 0, "Zero amount");
        require(amount <= address(this).balance, "Not enough funds");
        require(recipient != address(0), "Zero recipient");
        require(recipient != address(this), "Recipient is contract");
        require(bytes(purpose).length > 0, "Empty purpose");
        require(
            duration >= MIN_VOTING_PERIOD && duration <= MAX_VOTING_PERIOD,
            "Bad duration"
        );

        id = _requests.length;
        uint256 deadline = block.timestamp + duration;

        _requests.push(
            Request({
                id: id,
                recipient: recipient,
                amount: amount,
                purpose: purpose,
                proposer: msg.sender,
                votesFor: 0,
                votesAgainst: 0,
                memberCountSnapshot: memberCount,
                createdAt: block.timestamp,
                votingStartedAt: block.timestamp,
                deadline: deadline,
                duration: duration,
                round: 1,
                status: Status.Open
            })
        );

        emit RequestCreated(id, msg.sender, recipient, amount, purpose, deadline);
    }

    /// @notice Проголосовать «за» или «против». Один голос на раунд.
    function vote(uint256 id, bool support) external onlyMember {
        Request storage r = _getRequest(id);

        require(r.status == Status.Open, "Not open");
        require(block.timestamp <= r.deadline, "Voting ended");
        require(memberSince[msg.sender] <= r.votingStartedAt, "Joined after request");
        require(_votedRound[id][msg.sender] != r.round, "Already voted");

        _votedRound[id][msg.sender] = r.round;

        if (support) {
            r.votesFor += 1;
            _voteChoice[id][msg.sender] = 1;
        } else {
            r.votesAgainst += 1;
            _voteChoice[id][msg.sender] = 2;
        }

        emit Voted(id, msg.sender, support, r.votesFor, r.votesAgainst);
    }

    /// @notice Исполняет только автор заявки или админ.
    function execute(uint256 id) external onlyProposerOrAdmin(id) nonReentrant {
        Request storage r = _getRequest(id);

        require(r.status == Status.Open, "Not open");
        require(_isApproved(r), "Not approved");
        require(address(this).balance >= r.amount, "Not enough funds");

        // Сначала состояние, потом перевод.
        r.status = Status.Executed;

        (bool ok, ) = r.recipient.call{value: r.amount}("");
        require(ok, "Transfer failed");

        emit Executed(id, r.recipient, r.amount);
    }

    /// @notice Отмена. Автор — только до одобрения, админ — в любой момент.
    function cancelRequest(uint256 id) external onlyProposerOrAdmin(id) {
        Request storage r = _getRequest(id);

        require(r.status == Status.Open, "Not open");
        require(msg.sender == admin || !_isApproved(r), "Approved: admin only");

        r.status = Status.Canceled;
        emit RequestCanceled(id, msg.sender);
    }

    /// @notice Закрыть просроченную заявку, если она не набрала голосов.
    function expire(uint256 id) external onlyMember {
        Request storage r = _getRequest(id);

        require(r.status == Status.Open, "Not open");
        require(block.timestamp > r.deadline, "Deadline not passed");
        require(!_isApproved(r), "Approved");

        r.status = Status.Expired;
        emit RequestExpired(id, msg.sender);
    }

    /// @notice Сменить получателя и начать голосование заново.
    /// @dev Полезно, если получатель не принимает ETH. Все голоса сбрасываются,
    ///      чтобы нельзя было подменить получателя после одобрения.
    function changeRecipient(uint256 id, address payable newRecipient)
        external
        onlyProposerOrAdmin(id)
    {
        Request storage r = _getRequest(id);

        require(r.status == Status.Open, "Not open");
        require(newRecipient != address(0), "Zero recipient");
        require(newRecipient != address(this), "Recipient is contract");
        require(newRecipient != r.recipient, "Same recipient");

        address oldRecipient = r.recipient;
        r.recipient = newRecipient;
        r.votesFor = 0;
        r.votesAgainst = 0;
        r.round += 1;
        r.votingStartedAt = block.timestamp;
        r.deadline = block.timestamp + r.duration;

        emit RecipientChanged(id, oldRecipient, newRecipient, r.deadline);
    }

    // ---------------------------------------------------------------------
    // Просмотр
    // ---------------------------------------------------------------------

    function getMembers() external view returns (address[] memory) {
        return _members;
    }

    function requestsCount() external view returns (uint256) {
        return _requests.length;
    }

    function getRequest(uint256 id) external view returns (Request memory) {
        return _getRequest(id);
    }

    function votesNeeded() external view returns (uint256) {
        return memberCount / 2 + 1;
    }

    function votesNeededFor(uint256 id) external view returns (uint256) {
        return _getRequest(id).memberCountSnapshot / 2 + 1;
    }

    function isApproved(uint256 id) external view returns (bool) {
        return _isApproved(_getRequest(id));
    }

    function canExecute(uint256 id) external view returns (bool) {
        Request storage r = _getRequest(id);
        return r.status == Status.Open &&
            _isApproved(r) &&
            address(this).balance >= r.amount;
    }

    /// @notice 0 — не голосовал, 1 — «за», 2 — «против».
    function getVote(uint256 id, address member) public view returns (uint8) {
        Request storage r = _getRequest(id);
        if (_votedRound[id][member] != r.round) return 0;
        return _voteChoice[id][member];
    }

    function hasVoted(uint256 id, address member) external view returns (bool) {
        return getVote(id, member) != 0;
    }

    // ---------------------------------------------------------------------
    // Внутреннее
    // ---------------------------------------------------------------------

    function _isApproved(Request storage r) private view returns (bool) {
        return
            r.votesFor * 2 > r.memberCountSnapshot &&
            r.votesFor > r.votesAgainst;
    }

    function _getRequest(uint256 id) private view returns (Request storage) {
        require(id < _requests.length, "No such request");
        return _requests[id];
    }
}

// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IOrtaqQor {
    function execute(uint256 id) external;
}

/// @dev Тестовый контракт-участник. При получении ETH пытается повторно вызвать execute.
contract ReentrantMember {
    address public immutable owner;
    address public target;
    uint256 public requestId;
    bool public attacked;
    uint256 public received;

    constructor() {
        owner = msg.sender;
    }

    modifier onlyOwner() {
        require(msg.sender == owner, "not owner");
        _;
    }

    function setAttack(address _target, uint256 _requestId) external onlyOwner {
        target = _target;
        requestId = _requestId;
    }

    function depositTo(address qor) external payable onlyOwner {
        (bool ok, ) = qor.call{value: msg.value}(abi.encodeWithSignature("deposit()"));
        require(ok, "deposit failed");
    }

    function createOn(
        address qor,
        uint256 amount,
        address payable recipient,
        string calldata purpose,
        uint256 duration
    ) external onlyOwner {
        (bool ok, ) = qor.call(
            abi.encodeWithSignature(
                "createRequest(uint256,address,string,uint256)",
                amount,
                recipient,
                purpose,
                duration
            )
        );
        require(ok, "create failed");
    }

    function executeOn(address qor, uint256 id) external onlyOwner {
        (bool ok, ) = qor.call(abi.encodeWithSignature("execute(uint256)", id));
        require(ok, "execute failed");
    }

    receive() external payable {
        received += msg.value;

        if (!attacked && target != address(0)) {
            attacked = true;
            (bool ok, ) = target.call(abi.encodeWithSignature("execute(uint256)", requestId));
            // Повторный вход должен быть заблокирован nonReentrant.
            require(!ok, "Reentrancy was not blocked");
        }
    }
}

/// @dev Получатель, который всегда отказывается принимать ETH.
contract RejectingReceiver {
    receive() external payable {
        revert("No ETH");
    }
}

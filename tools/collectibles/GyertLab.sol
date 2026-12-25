// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.39;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";

/// Disposable lab. No link to a Gyert account, login credential or phone.
contract GyertLab is ERC721 {
    using Strings for uint256;
    enum Kind { Developer, Handle, Number }
    enum Pose { Coding, Thinking, Celebrating }
    enum Backdrop { Aurora, Twilight, Sunrise }
    enum Pattern { Grid, Stars, Waves }

    struct Item {
        Kind kind;
        Pose pose;
        Backdrop backdrop;
        Pattern pattern;
        string label;
    }

    uint256 public constant HANDLE_CAP = 5000;
    address public immutable issuer;
    uint256 public lastSerial;
    mapping(uint256 => Item) private items;
    mapping(address => uint256) public handles;
    mapping(string => uint256) public handleSerial;
    mapping(uint64 => uint256) public numberSerial;

    error WrongNetwork();
    error Unauthorized();
    error InvalidIdentifier();
    error AlreadyIssued();
    error HandleLimit();

    constructor() ERC721("Gyert Lab", "GYLAB") {
        if (block.chainid != 31337) revert WrongNetwork();
        issuer = msg.sender;
    }

    modifier onlyLab() {
        if (msg.sender != issuer) revert Unauthorized();
        _;
    }

    function issueDeveloper(address to, Pose pose, Backdrop backdrop, Pattern pattern)
        external onlyLab returns (uint256 serial)
    {
        serial = ++lastSerial;
        items[serial] = Item(Kind.Developer, pose, backdrop, pattern, "Developer");
        _safeMint(to, serial);
    }

    // Synthetic lab namespace. Only lowercase ASCII and digits are accepted.
    function issueHandle(address to, string calldata handle)
        external onlyLab returns (uint256 serial)
    {
        bytes calldata value = bytes(handle);
        if (value.length < 5 || value.length > 32) revert InvalidIdentifier();
        for (uint256 i = 0; i < value.length; ++i) {
            bytes1 c = value[i];
            if (!(c >= "a" && c <= "z") && !(i > 0 && c >= "0" && c <= "9"))
                revert InvalidIdentifier();
        }
        if (handleSerial[handle] != 0) revert AlreadyIssued();
        serial = ++lastSerial;
        handleSerial[handle] = serial;
        items[serial].kind = Kind.Handle;
        items[serial].label = string.concat("@", handle);
        _safeMint(to, serial);
    }

    function issueNumber(address to, uint64 number)
        external onlyLab returns (uint256 serial)
    {
        if (number == 0) revert InvalidIdentifier();
        if (numberSerial[number] != 0) revert AlreadyIssued();
        serial = ++lastSerial;
        numberSerial[number] = serial;
        items[serial].kind = Kind.Number;
        items[serial].label = string.concat("Lab number ", uint256(number).toString());
        _safeMint(to, serial);
    }

    // One accounting path for mint, transfer, approved operators and receiver callbacks.
    function _update(address to, uint256 serial, address auth)
        internal override returns (address from)
    {
        from = super._update(to, serial, auth);
        if (items[serial].kind == Kind.Handle && from != to) {
            if (from != address(0)) --handles[from];
            if (to != address(0) && ++handles[to] > HANDLE_CAP) revert HandleLimit();
        }
    }

    function tokenURI(uint256 serial) public view override returns (string memory) {
        _requireOwned(serial);
        Item storage item = items[serial];
        string memory traits = "[]";
        if (item.kind == Kind.Developer) {
            string[3] memory poses = [string("Coding"), "Thinking", "Celebrating"];
            string[3] memory backgrounds = [string("Aurora"), "Twilight", "Sunrise"];
            string[3] memory patterns = [string("Grid"), "Stars", "Waves"];
            traits = string.concat(
                '[{"trait_type":"Pose","value":"', poses[uint8(item.pose)],
                '"},{"trait_type":"Background","value":"', backgrounds[uint8(item.backdrop)],
                '"},{"trait_type":"Pattern","value":"', patterns[uint8(item.pattern)], '"}]'
            );
        }
        // Labels contain only validated ASCII or contract constants.
        bytes memory data = abi.encodePacked(
            '{"name":"', item.label, " #", serial.toString(),
            '","description":"Gyert test collection. No real-world rights.","serial":',
            serial.toString(), ',"attributes":', traits, "}"
        );
        return string.concat("data:application/json;base64,", Base64.encode(data));
    }
}

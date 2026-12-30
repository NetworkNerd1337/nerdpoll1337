# Configurations

Find a line in every device's configuration, and check them all against your own rules.

[Back to the documentation index](README.md)

## Contents

- [Before you start](#before-you-start)
- [Search](#search)
- [Rules](#rules)
  - [Add a rule](#add-a-rule)
  - [How lines match](#how-lines-match)
  - [Look inside sections](#look-inside-sections)
  - [Passwords and keys in a rule](#passwords-and-keys-in-a-rule)
  - [When rules are checked](#when-rules-are-checked)
  - [Read the results](#read-the-results)
  - [Accept a device that breaks a rule](#accept-a-device-that-breaks-a-rule)
  - [Be told when a device stops following a rule](#be-told-when-a-device-stops-following-a-rule)
- [What NerdPoll does not do](#what-nerdpoll-does-not-do)
- [See also](#see-also)

## Before you start

**Configurations** reads the [configuration backups](discovery.md#configuration-backups) that scans keep. An administrator turns them on in [the network form](features.md#the-network-form).

- Only each device's newest backup counts.
- Secrets are masked before NerdPoll looks. No search and no rule can find a password, community, or key.
- Everyone who can sign in can search and read the results. Administrators make the rules.

## Search

Open **Configurations** › **Search**, and type part of a line. Capital letters do not matter, and `*` stands for any characters.

| Type | To find |
| --- | --- |
| `ntp server 192.0.2.1` | Every line with that text, also `ntp server 192.0.2.10` |
| `ntp server * prefer` | Each preferred NTP server |
| `snmp-server community` | Each SNMP community line, with the community as `<masked>` |

- **Devices with it** lists each device with its first 20 lines that match and their numbers.
- **Devices without it** lists the devices that have no such line.
- The filters for network, site, vendor, platform, and role narrow the devices.
- **Export CSV** saves every line that matches, as `nerdpoll-configuration-search.csv`.

The line above the list says how many configurations NerdPoll searched, and how many devices have no backup. A device without a backup is in neither list.

The first search of a large inventory takes longest, about 20 seconds for 1,000 configurations. NerdPoll stops a search after 15 seconds and says how many it has not read. **Search again** goes on from there. NerdPoll keeps the masked text in memory, so later searches are quick.

There are no regular expressions. Any other sign, such as `.` or `(`, stands for itself.

## Rules

A rule names lines that each device must have, or must not have.

### Add a rule

1. Open **Configurations** › **Rules** and choose **Add rule**.
2. Give it a name. The description can say why the rule is there.
3. Type the lines under **Must have**, **Must not have**, or both, one on each line.
4. Choose the devices it covers. Each limit you set narrows it further. With none, it covers every device.
5. Choose **Save**. NerdPoll checks the backups it has at once.

| Field | What it holds |
| --- | --- |
| **Name** | Up to 120 characters. Each rule has its own. |
| **Must have**, **Must not have** | Up to 50 lines each, of up to 300 characters. |
| **In each section** | The [heading of a section](#look-inside-sections), when the lines belong in one. |
| **Network**, **Site**, **Vendor**, **Platform**, **Role** | Which devices it covers. A rule for one network is deleted with that network. |
| **Check devices by this rule** | Clear it to keep the rule and not use it. |

### How lines match

A rule's line must match a whole line, from the first word to the last. Capital letters and the number of spaces do not matter.

| Line in the rule | Matches | Does not match |
| --- | --- | --- |
| `ntp server 192.0.2.1` | `ntp server 192.0.2.1` | `ntp server 192.0.2.10`, `no ntp server 192.0.2.1` |
| `ntp server 192.0.2.1*` | `ntp server 192.0.2.1 prefer`, and `ntp server 192.0.2.10` too | `no ntp server 192.0.2.1` |
| `logging host *` | Every log server | `logging buffered 16384` |

### Look inside sections

Some lines only mean something under a heading. Type the heading in **In each section**, such as `line vty *` or `router bgp *`.

- Each section with such a heading is checked by itself. When `line vty 0 4` follows the rule and `line vty 5 15` does not, the device breaks it.
- A section is the lines under the heading that are indented further than it is. This fits IOS, NX-OS, EOS, VRP, Comware, FortiOS, and PAN-OS.
- A device with no such section has **nothing to check**. It neither follows the rule nor breaks it.
- Junos backups have no sections: each line is a whole `set` command. Use the full command as the line.

### Passwords and keys in a rule

Everyone can read a rule, so NerdPoll refuses one that holds a password, community, or key that it recognizes. Put `*` in its place: `snmp-server community *` finds every community.

Do not type a secret into a rule's name, description, or lines.

### When rules are checked

- After each scan, NerdPoll checks the devices of that network that have a new backup.
- When a rule is added or changed, NerdPoll checks every device it covers.

The page says so while a check runs. A large inventory takes some minutes the first time.

### Read the results

Each rule counts the devices it covers:

| Count | What it means |
| --- | --- |
| **break it** | At least one line is missing, or is there and must not be. |
| **follow it** | Every line is as the rule wants. |
| **with nothing to check** | The rule is about sections, and the configuration has none of them. |
| **not checked** | There is no backup, or it was not checked yet. Such a device never counts as following a rule. |

Select a count to list its devices under **Devices**. For one that breaks a rule, **Why** has the missing lines, and the lines that must not be there with their numbers. **Export CSV** saves the list as `nerdpoll-configuration-rules.csv`.

Broken rules also show in two other places:

- **[Needs attention](features.md#needs-attention)** on the dashboard counts every time a device breaks a rule.
- The **Configuration** card on a device's page lists the rules it breaks.

### Accept a device that breaks a rule

An administrator can accept one, with a reason and, if you like, a last day. It leaves the list and the counts until then. It works as for a [crypto finding](crypto.md#accept-a-finding).

An acceptance is for one device and one rule. It stays when the rule or the configuration changes, and goes when either the rule or the device is deleted.

### Be told when a device stops following a rule

The [webhook event](webhooks.md#events) `config.rule_broken` says when a device that followed a rule no longer does. NerdPoll sends it once.

It sends nothing for:

- devices that already broke a rule when you added it or changed its lines;
- a device's first backup;
- a device that is accepted for that rule.

## What NerdPoll does not do

NerdPoll only reads. It never changes a configuration to follow a rule, and it asks no device anything for this page.

## See also

- [Configuration backups](discovery.md#configuration-backups)
- [Webhooks](webhooks.md)
- [Subnets, VLANs, and the other pages](features.md)
- [Security](security.md#configuration-backups)

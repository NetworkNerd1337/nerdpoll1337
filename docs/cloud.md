# Cloud networks

How NerdPoll reads network resources from AWS and Azure, what you set up for it, and what each scan turns into devices and links.

[Back to the documentation index](README.md)

A cloud network is a network whose devices come from a cloud provider's API instead of SNMP and SSH. AWS and Azure are built. GCP is planned: see [Roadmap](roadmap.md). Administrators set up the credential and the network. Everyone can browse the results.

## Contents

- [What NerdPoll reads in AWS](#what-nerdpoll-reads-in-aws)
- [1. Give NerdPoll read-only access](#1-give-nerdpoll-read-only-access)
  - [The IAM policy](#the-iam-policy)
  - [A role in another account](#a-role-in-another-account)
- [2. Add the AWS credential](#2-add-the-aws-credential)
- [3. Add an AWS network](#3-add-an-aws-network)
- [4. Scan](#4-scan)
- [How AWS resources become devices](#how-aws-resources-become-devices)
  - [Links](#links)
- [Regions that cannot be read](#regions-that-cannot-be-read)
- [What NerdPoll reads in Azure](#what-nerdpoll-reads-in-azure)
- [Azure 1. Give NerdPoll the Reader role](#azure-1-give-nerdpoll-the-reader-role)
- [Azure 2. Add the Azure credential](#azure-2-add-the-azure-credential)
- [Azure 3. Add an Azure network](#azure-3-add-an-azure-network)
- [Azure 4. Scan](#azure-4-scan)
- [How Azure resources become devices](#how-azure-resources-become-devices)
  - [Azure links](#azure-links)
  - [Virtual WAN hubs](#virtual-wan-hubs)
- [Subscriptions that cannot be read](#subscriptions-that-cannot-be-read)
- [Security](#security)
- [See also](#see-also)

## What NerdPoll reads in AWS

In each region you list, NerdPoll reads:

- VPCs, their subnets, and their route tables.
- Internet gateways, egress-only internet gateways, and NAT gateways.
- Transit gateways, their VPC and Direct Connect gateway attachments, and transit gateway peerings.
- Virtual private gateways, customer gateways, and Site-to-Site VPN connections, with the state of each tunnel.
- VPC peering connections, VPC endpoints, Elastic Load Balancing (Application, Network, and Gateway Load Balancers), and AWS Network Firewall.
- Direct Connect connections, virtual interfaces, and Direct Connect gateways.
- EC2 instances, only when the network has **Include EC2 instances** on.

NerdPoll only reads. Every call is a `Describe` or `List` call, and the policy below allows nothing else.

## 1. Give NerdPoll read-only access

Create an IAM user for NerdPoll with an access key, and give it the policy below. Better, give the user only `sts:AssumeRole` on a role that has the policy, and enter that role on the credential: NerdPoll then signs in as the role, and its sessions last one hour.

### The IAM policy

This is every action NerdPoll calls. A test in `server/test/cloud.test.ts` checks that the code calls exactly these actions, so the list stays true.

<!-- policy:start -->
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "NerdPollReadNetwork",
      "Effect": "Allow",
      "Action": [
        "directconnect:DescribeConnections",
        "directconnect:DescribeDirectConnectGateways",
        "directconnect:DescribeVirtualInterfaces",
        "ec2:DescribeCustomerGateways",
        "ec2:DescribeEgressOnlyInternetGateways",
        "ec2:DescribeInstances",
        "ec2:DescribeInternetGateways",
        "ec2:DescribeNatGateways",
        "ec2:DescribeRouteTables",
        "ec2:DescribeSubnets",
        "ec2:DescribeTransitGatewayAttachments",
        "ec2:DescribeTransitGatewayPeeringAttachments",
        "ec2:DescribeTransitGateways",
        "ec2:DescribeVpcEndpoints",
        "ec2:DescribeVpcPeeringConnections",
        "ec2:DescribeVpcs",
        "ec2:DescribeVpnConnections",
        "ec2:DescribeVpnGateways",
        "elasticloadbalancing:DescribeLoadBalancers",
        "network-firewall:DescribeFirewall",
        "network-firewall:ListFirewalls"
      ],
      "Resource": "*"
    }
  ]
}
```
<!-- policy:end -->

`ec2:DescribeVpnConnections` returns each tunnel's pre-shared key. NerdPoll drops the keys as soon as AWS answers: see [Security](#security). If you would rather AWS never send them, leave the action out. NerdPoll then logs that the region could not be read, so also leave out the regions that have VPNs, or accept that they fail.

`sts:GetCallerIdentity` needs no permission. NerdPoll calls it to check the credential and to learn the account ID.

### A role in another account

To read an account other than the user's own, create a role there with the policy above, and a trust policy that lets the NerdPoll user assume it. An external ID guards against the confused-deputy problem: choose a random value, put it in the trust policy, and enter it on the credential.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "AWS": "arn:aws:iam::111122223333:user/nerdpoll" },
      "Action": "sts:AssumeRole",
      "Condition": { "StringEquals": { "sts:ExternalId": "placeholder-external-id" } }
    }
  ]
}
```

Give the NerdPoll user `sts:AssumeRole` on that role's ARN.

## 2. Add the AWS credential

On **Credentials**, choose **Add AWS**.

- **Access key ID** and **Secret access key**: the NerdPoll user's access key. The secret is encrypted at rest and never shown again.
- **Role ARN** (optional): the role NerdPoll assumes, such as `arn:aws:iam::111122223333:role/NerdPollReadOnly`. Leave it empty to use the key's own permissions.
- **External ID** (optional): the external ID the role's trust policy asks for. It is stored encrypted, like the secret.

**Test** signs in with STS `GetCallerIdentity` in `us-east-1` (assuming the role first, when there is one) and shows the account ID and the ARN NerdPoll is signed in as. It needs no device address.

## 3. Add an AWS network

On **Networks**, choose **Add network**, then set **Kind** to **AWS account**.

- **AWS credential**: the credential to read with.
- **Regions**: one region per line, such as `us-east-1`. NerdPoll reads them in order.
- **Include EC2 instances**: also add each instance as a device, linked to its subnet. Off by default: an account can hold far more instances than network resources.
- **Site**: optional. When it is empty, each device's site is its region.

A network's kind is fixed once it is saved. SNMP, SSH, targets, and crawling do not apply to an AWS network. Schedules work as for any network.

## 4. Scan

**Scan now** reads each region in turn. The scan page counts regions, not addresses, and the log has one line per region with what it found:

```text
Reading 2 AWS regions with Lab AWS.
Signed in to AWS account 111122223333.
us-east-1: 8 resources (2 VPCs, 3 subnets, 1 transit gateway, 3 gateways, 2 VPN tunnels).
eu-west-1: could not be read: UnauthorizedOperation: You are not authorized to perform this operation. NerdPoll keeps what it found there before.
Done: 1 region of 2 read, 8 resources, 8 new.
```

After a scan, a NerdGram connection with **Send a network's diagram after each completed scan** sends the network's diagram, as for any network.

## How AWS resources become devices

| In AWS | In NerdPoll |
| --- | --- |
| VPC | A device with the platform **AWS VPC router** and the role router. Its name is the VPC's `Name` tag, or its ID. |
| Subnet | An interface of its VPC router, named by the subnet ID. It holds the subnet's router address (the network address + 1, which AWS reserves for the VPC router) and, for IPv6, the subnet's prefix. Its VRF is the VPC's name. |
| Route table | The VPC router's routes, on its device page. |
| Internet gateway, egress-only internet gateway, NAT gateway, virtual private gateway, Direct Connect gateway | A device with the role gateway. A NAT gateway's address is its private address. |
| Transit gateway | A device with the platform **AWS Transit Gateway** and the role router. |
| VPC endpoint, load balancer, Network Firewall | A device with the role endpoint, load balancer, or firewall. |
| VPN tunnel | An interface of its virtual private gateway or transit gateway, holding the tunnel's AWS outside address, up or down as AWS reports it. |
| Direct Connect virtual interface | An interface of its Direct Connect gateway or virtual private gateway, holding the Amazon side's address. |
| EC2 instance | A device with the role server, with one interface per network interface. Only with **Include EC2 instances**. |

Every device shows a **Cloud** card on its page: the resource ID (an ARN for load balancers and firewalls), the account, the region, what AWS says about it, and for a VPC router its routes. The vendor is Amazon Web Services and **Read by** is AWS. A resource keeps the role and site you give it on its page, as a polled device does.

NerdPoll matches resources by their ID, so a renamed VPC stays the same device. A resource that is gone from a region NerdPoll read is removed.

### Links

Links in an AWS network are what AWS states, drawn solid. On the device page their kind is **Cloud**.

- A resource in a subnet (a NAT gateway, an endpoint, a load balancer, a firewall endpoint, an instance) links to the VPC router on that subnet's interface.
- A gateway links to each VPC it is attached to. A transit gateway links to each VPC and Direct Connect gateway it is attached to, on the attachment's ID. The far side's interface is named after the gateway.
- A VPC peering links the two VPC routers. A transit gateway peering links the two transit gateways.
- Each VPN tunnel links the gateway to the customer gateway, labeled **IPsec tunnel**.
- Each Direct Connect virtual interface links its gateway to the customer router, labeled with its VLAN.

A far end NerdPoll does not read becomes an external device in the diagram: a customer gateway (named by its `Name` tag or its address), a Direct Connect customer router (by its address), a VPC or transit gateway in another account or in a region you did not list (by its ID, account, and region).

NerdGram gets each subnet's VRF, so a diagram grouped by VRF draws each VPC as its own group.

## Regions that cannot be read

A region fails when the credential has no permission there, the region is not enabled for the account, or AWS cannot be reached. NerdPoll logs the error, skips the region, and keeps the devices it found there before. The scan fails only when NerdPoll cannot sign in, or when no region can be read.

## What NerdPoll reads in Azure

NerdPoll reads Azure through [Azure Resource Graph](https://learn.microsoft.com/azure/governance/resource-graph/overview): one read-only query per subscription, paged 1,000 rows at a time. It reads these resource types, and no other:

- `microsoft.network/virtualnetworks`: VNets, their subnets, and their peerings.
- `microsoft.network/networkinterfaces`: the addresses of private endpoints and virtual machines.
- `microsoft.network/routetables`: the routes of the subnets that use them.
- `microsoft.network/natgateways` and `microsoft.network/publicipaddresses`.
- `microsoft.network/virtualnetworkgateways`, `microsoft.network/localnetworkgateways`, and `microsoft.network/connections`: VPN and ExpressRoute gateways and their connections.
- `microsoft.network/expressroutecircuits`: circuits and their peerings.
- `microsoft.network/azurefirewalls`, `microsoft.network/loadbalancers`, `microsoft.network/applicationgateways`, `microsoft.network/bastionhosts`, and `microsoft.network/privateendpoints`.
- `microsoft.network/virtualwans` and `microsoft.network/virtualhubs`: Virtual WAN hubs.
- `microsoft.compute/virtualmachines`, only when the network has **Include virtual machines** on.

A test in `server/test/azure.test.ts` checks that this list names every type the code reads. NerdPoll builds each query from that fixed list, and refuses any other type.

## Azure 1. Give NerdPoll the Reader role

Create a service principal for NerdPoll with the built-in **Reader** role on each subscription it should read. Reader allows only reads, and Resource Graph returns only what the principal may read. With the Azure CLI:

```bash
az ad sp create-for-rbac --name nerdpoll-reader --role Reader --scopes /subscriptions/00000000-0000-0000-0000-000000000000
```

The output has `tenant` (the directory ID), `appId` (the application ID), and `password` (the client secret). Add `--scopes` once per subscription, or give the role on a management group to cover every subscription under it. A client secret expires: the CLI's default is one year. Add a new secret before it does, and update the credential.

NerdPoll signs in to `login.microsoftonline.com` and reads from `management.azure.com`, both over HTTPS. It needs no other host. National clouds (Azure Government, Azure China) are not supported yet.

## Azure 2. Add the Azure credential

On **Credentials**, choose **Add Azure**.

- **Directory (tenant) ID**: the Microsoft Entra tenant, a GUID.
- **Application (client) ID**: the service principal's application, a GUID.
- **Client secret**: the secret's value, not its ID. It is encrypted at rest and never shown again.

**Test** signs in with the client-credentials flow, lists the subscriptions the principal can read, and shows each one's name and ID. It needs no device address.

## Azure 3. Add an Azure network

On **Networks**, choose **Add network**, then set **Kind** to **Azure subscriptions**.

- **Azure credential**: the credential to read with.
- **Subscriptions**: optional. One subscription ID per line. Leave it empty to read every subscription the credential can read; a subscription added to the principal later is then read at the next scan.
- **Include virtual machines**: also add each VM as a device, linked to its subnet. Off by default.
- **Site**: optional. When it is empty, each device's site is its Azure location, such as `eastus`.

A network's kind is fixed once it is saved. One network can hold every subscription, so a peering between two of them joins both VNets in one diagram.

## Azure 4. Scan

**Scan now** signs in, then reads each subscription in turn. The scan page counts subscriptions, and the log has one line per subscription:

```text
Signing in to Azure tenant aaaaaaaa-0000-4000-8000-000000000001 with Lab Azure.
Signed in. The credential can read 2 subscriptions.
lab-locked (00000000-0000-0000-0000-000000000002): could not be read: AuthorizationFailed: The client does not have authorization to perform action 'Microsoft.ResourceGraph/resources/read'. NerdPoll keeps what it found there before.
lab-connectivity (00000000-0000-0000-0000-000000000000): 12 resources (2 VNets, 6 subnets, 4 gateways, 1 ExpressRoute circuit, 1 VPN connection).
Done: 1 subscription of 2 read, 12 resources, 12 new.
```

## How Azure resources become devices

| In Azure | In NerdPoll |
| --- | --- |
| Virtual network | A device with the platform **Azure VNet router** and the role router. |
| Subnet | An interface of its VNet router, named by the subnet. It holds the subnet's gateway address (the network address + 1, which Azure reserves for the default gateway) and, for IPv6, the subnet's prefix. Its description names its prefixes and network security group. Its VRF is the VNet's name. |
| Route table | The routes of the VNet router whose subnets use it, on its device page. |
| VPN gateway, ExpressRoute gateway | A device with the role gateway. Its GatewaySubnet interface holds its BGP peering address, and its public addresses are on an interface named `public`. |
| ExpressRoute circuit | A device with the role gateway, with an interface per peering and path (such as `AzurePrivatePeering primary`) holding Microsoft's address: the second address of each /30. Its provider, location, and bandwidth are on its Cloud card. |
| Azure Firewall, load balancer, application gateway, Bastion, NAT gateway, private endpoint | A device with the role firewall, load balancer, gateway, or endpoint, with an interface on each subnet it is in. |
| Virtual WAN hub | A device with the platform **Azure Virtual WAN hub** and the role router. Its `hub router` interface holds the hub's router addresses. |
| Virtual machine | A device with the role server, with one interface per network interface, up when the VM runs. Only with **Include virtual machines**. |

Every device shows a **Cloud** card: the resource ID, the **Subscription**, the **Location**, and what Azure says about it. The vendor is Microsoft Azure and **Read by** is Azure. NerdPoll matches resources by their resource ID, so a renamed resource stays the same device; a resource that is gone from a subscription NerdPoll read is removed, and one Azure is deleting is skipped.

### Azure links

Links in an Azure network are what Azure states, drawn solid, of kind **Cloud**.

- A resource in a subnet links to the VNet router on that subnet's interface.
- A connected VNet peering links the two VNet routers, labeled **VNet peering**. A peering that is not connected is not a link.
- An IPsec connection links its VPN gateway to the local network gateway, labeled **IPsec tunnel**. The local network gateway is an external device named after it, with its public address.
- An ExpressRoute connection links its gateway to the circuit, labeled **ExpressRoute**. Each circuit peering links the circuit to the customer's router (the first address of each /30), labeled with its VLAN.
- A VNet-to-VNet connection links the two gateways.

A VNet in a subscription the scan did not read becomes an external device named with its subscription ID.

### Virtual WAN hubs

Resource Graph does not index a hub's VNet connections. NerdPoll finds them from the other side: a VNet connected to a hub has a peering to the hub's managed VNet, whose name starts with `HV_<hub name>_`. NerdPoll links such a VNet to the hub, labeled **hub connection**. This rests on how Azure names the managed VNet, which Microsoft does not document as a contract: if a hub connection is missing from a diagram, that is the reason. Tell us in an issue.

## Subscriptions that cannot be read

A subscription fails when the credential has no Reader role there, the subscription is disabled, or Azure cannot be reached or throttles too long. NerdPoll logs the error, skips the subscription, and keeps the devices it found there before. A listed subscription the credential cannot see is logged and kept the same way. The scan fails only when NerdPoll cannot sign in, or when no subscription can be read. See [Troubleshooting](troubleshooting.md#azure-scans).

## Security

- The secret access key and the external ID are encrypted at rest like every NerdPoll secret, with the column as associated data. The API returns only whether each is set. See [Security](security.md).
- NerdPoll never stores, returns, or logs a VPN pre-shared key. AWS returns the keys in `DescribeVpnConnections`; the adapter copies only the fields it needs (the IDs, the state, and each tunnel's outside address and status), and a test checks that no key reaches the database, the API, or the log.
- NerdPoll sets no custom endpoint: the AWS SDK picks each region's public endpoint, over TLS.
- The Azure client secret is encrypted at rest the same way. The API returns the tenant and application IDs, which are not secrets, and only whether the client secret is set.
- Resource Graph returns whole resources, and some hold key material: a connection's shared key, an ExpressRoute authorization key, a circuit's service key, a VM's admin password. The Azure adapter removes every property whose name is a key, secret, or password as each row arrives, before anything else sees it, and a test checks that none reaches the database, the API, or the log.
- Tests and the acceptance lab never call AWS or Azure. They use a fake AWS account and a fake Azure tenant, or canned responses through each SDK's request handler or HTTP client.

## See also

- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
- [HTTP API](api.md)

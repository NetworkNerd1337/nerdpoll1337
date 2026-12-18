# Cloud networks

How NerdPoll reads network resources from AWS, what you set up for it, and what each scan turns into devices and links.

[Back to the documentation index](README.md)

A cloud network is a network whose devices come from a cloud provider's API instead of SNMP and SSH. AWS is built. Azure and GCP are planned: see [Roadmap](roadmap.md). Administrators set up the credential and the network. Everyone can browse the results.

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

## Security

- The secret access key and the external ID are encrypted at rest like every NerdPoll secret, with the column as associated data. The API returns only whether each is set. See [Security](security.md).
- NerdPoll never stores, returns, or logs a VPN pre-shared key. AWS returns the keys in `DescribeVpnConnections`; the adapter copies only the fields it needs (the IDs, the state, and each tunnel's outside address and status), and a test checks that no key reaches the database, the API, or the log.
- NerdPoll sets no custom endpoint: the AWS SDK picks each region's public endpoint, over TLS.
- Tests and the acceptance lab never call AWS. They use a fake AWS account, or canned AWS responses through the SDK's request handler.

## See also

- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
- [HTTP API](api.md)

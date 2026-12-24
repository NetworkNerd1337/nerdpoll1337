# Cloud networks

How NerdPoll reads network resources from AWS, Azure, and GCP, what you set up for it, and what each scan turns into devices and links.

[Back to the documentation index](README.md)

A cloud network is a network whose devices come from a cloud provider's API instead of SNMP and SSH. AWS, Azure, and GCP are built. Administrators set up the credential and the network. Everyone can browse the results.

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
- [What NerdPoll reads in GCP](#what-nerdpoll-reads-in-gcp)
- [GCP 1. Give NerdPoll a read-only service account](#gcp-1-give-nerdpoll-a-read-only-service-account)
- [GCP 2. Add the GCP credential](#gcp-2-add-the-gcp-credential)
- [GCP 3. Add a GCP network](#gcp-3-add-a-gcp-network)
- [GCP 4. Scan](#gcp-4-scan)
- [How GCP resources become devices](#how-gcp-resources-become-devices)
  - [GCP links](#gcp-links)
- [Projects that cannot be read](#projects-that-cannot-be-read)
- [Hybrid links](#hybrid-links)
  - [How the joins work](#how-the-joins-work)
  - [Ambiguous matches](#ambiguous-matches)
  - [Hybrid links in diagrams](#hybrid-links-in-diagrams)
  - [IKE settings of VPN tunnels](#ike-settings-of-vpn-tunnels)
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
- **Site**: optional. When it is empty, each device's site is its region. A resource keeps the site it was given when it was first read: a Site set or changed later reaches only resources read after it, and those whose site is empty.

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
| VPN tunnel | An interface of its virtual private gateway or transit gateway, holding the tunnel's AWS outside address and, from its inside /30, AWS's inside address, up or down as AWS reports it. On a VPN with dynamic routing, the BGP session inside each tunnel is a **Routing peer** of the gateway, learned by **AWS**: from AWS's inside address (the first of the /30) to the customer gateway's (the second), in the customer gateway's AS. AWS reports the tunnel's state, not the session's, so the peer shows `tunnel up` or `tunnel down`. |
| Direct Connect virtual interface | An interface of its Direct Connect gateway or virtual private gateway, holding the Amazon side's address. Each BGP peer of the virtual interface is a **Routing peer** of its gateway, with the BGP status AWS reports. |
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
- **Site**: optional. When it is empty, each device's site is its Azure location, such as `eastus`. A resource keeps the site it was given when it was first read: a Site set or changed later reaches only resources read after it, and those whose site is empty.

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
| VPN gateway, ExpressRoute gateway | A device with the role gateway. Its GatewaySubnet interface holds its BGP peering address, and its public addresses are on an interface named `public`. An IPsec connection with BGP on is a **Routing peer** of the VPN gateway, learned by **Azure**: from the gateway's BGP address to the local network gateway's, or, when that address is an APIPA one (`169.254.x`), from the gateway's custom APIPA addresses. Azure reports the connection's status, not the session's. |
| ExpressRoute circuit | A device with the role gateway, with an interface per peering and path (such as `AzurePrivatePeering primary`) holding Microsoft's address: the second address of each /30. Its provider, location, and bandwidth are on its Cloud card. Each path is a BGP session, a **Routing peer** learned by **Azure**, from Microsoft's address (AS 12076) to the customer's. Azure says whether a peering is enabled, not whether its session is established: an enabled peering shows as up. |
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

## What NerdPoll reads in GCP

NerdPoll reads GCP through the Compute Engine API, with list calls and one get call, in each project you list. It reads:

- VPC networks, with their peerings, and subnets, with their secondary ranges and IPv6 ranges.
- Cloud Routers, with their interfaces, their BGP peers, and their status (`routers.getRouterStatus`): each BGP session's state and the router's best routes.
- HA VPN gateways, Classic VPN gateways, VPN tunnels, and external VPN gateways.
- VLAN attachments (Dedicated and Partner Interconnect).
- Forwarding rules: load balancer frontends, Private Service Connect endpoints, and the addresses of Classic VPN gateways.
- VM instances, only when the network has **Include VM instances** on.

Regional lists use Compute Engine's aggregated lists, so one call reads every region of a project. NerdPoll only reads: `server/src/cloud/gcp/api.ts` lists each call and the permission it needs, and the role below grants those permissions and nothing else.

## GCP 1. Give NerdPoll a read-only service account

Create a service account for NerdPoll, give it the custom role below in each project it should read, and create a JSON key for it.

<!-- gcp-permissions:start -->
```yaml
# nerdpoll-role.yaml: the permissions NerdPoll uses, and no others.
title: NerdPoll reader
description: Read-only access to the network resources NerdPoll reads.
stage: GA
includedPermissions:
  - compute.externalVpnGateways.list
  - compute.forwardingRules.list
  - compute.instances.list
  - compute.interconnectAttachments.list
  - compute.networks.list
  - compute.routers.get
  - compute.routers.list
  - compute.subnetworks.list
  - compute.targetVpnGateways.list
  - compute.vpnGateways.list
  - compute.vpnTunnels.list
```
<!-- gcp-permissions:end -->

A test in `server/test/gcp.test.ts` checks that this list is exactly what the code uses. Leave out `compute.instances.list` if no network will include VM instances: a project whose instances cannot be listed fails while **Include VM instances** is on. With the gcloud CLI, for the project `example-project`:

```bash
gcloud iam roles create nerdPollReader --project example-project --file nerdpoll-role.yaml
```

```bash
gcloud iam service-accounts create nerdpoll-reader --project example-project --display-name "NerdPoll reader"
```

```bash
gcloud projects add-iam-policy-binding example-project --member serviceAccount:nerdpoll-reader@example-project.iam.gserviceaccount.com --role projects/example-project/roles/nerdPollReader
```

```bash
gcloud iam service-accounts keys create nerdpoll-key.json --iam-account nerdpoll-reader@example-project.iam.gserviceaccount.com
```

A project-level custom role applies only in its own project. To read several projects, create the role in each and bind it there, or create it once with `--organization` and bind it on each project or on a folder. A predefined role such as Compute Network Viewer (`roles/compute.networkViewer`) may cover these permissions, but Google changes predefined roles and NerdPoll's tests check only the custom role. If you use a predefined role, run **Test** and a scan, and read the log for `PERMISSION_DENIED`.

Many organizations forbid service account keys with the organization policy `iam.disableServiceAccountKeyCreation`. NerdPoll needs a key; ask your organization's administrator for an exception for this one service account. A key does not expire unless your organization sets an expiry: create a new key and update the credential from time to time, then delete the old key. Delete the downloaded file once you have pasted it into NerdPoll.

NerdPoll signs in at `oauth2.googleapis.com` and reads from `compute.googleapis.com`, both over HTTPS. It needs no other host. Workload identity federation, service account impersonation, and keys of other types (`authorized_user`, `external_account`) are not supported.

## GCP 2. Add the GCP credential

On **Credentials**, choose **Add GCP**, and paste the whole key file into **Service account key (JSON)**. NerdPoll checks that it is a service account key and keeps three of its fields:

- `client_email`: the service account, shown on the Credentials page.
- `project_id`: the key's project, shown on the Credentials page and used by **Test**.
- `private_key`: encrypted at rest and never shown again.

It drops every other field, the key file's `token_uri` among them: NerdPoll signs in only at `oauth2.googleapis.com`. To change the key, paste a new key file; to keep the stored one, leave the box empty.

**Test** signs a token request with the key, exchanges it for an access token with the read-only scope `https://www.googleapis.com/auth/compute.readonly`, and counts the VPC networks in the key's project. It needs no device address.

## GCP 3. Add a GCP network

On **Networks**, choose **Add network**, then set **Kind** to **GCP projects**.

- **GCP credential**: the credential to read with.
- **Projects**: one project ID per line, such as `example-project`. NerdPoll reads them in this order. A project ID is not a project's name or number. NerdPoll cannot list your projects: that would need the Resource Manager API, which it does not use.
- **Include VM instances**: also add each VM instance as a device, linked to its subnet. Off by default.
- **Site**: optional. When it is empty, each device's site is its region or zone, such as `us-central1`, or `global` for a VPC network. A resource keeps the site it was given when it was first read: a Site set or changed later reaches only resources read after it, and those whose site is empty.

A network's kind is fixed once it is saved. List a Shared VPC's host project with its service projects in one network, so peerings and attachments between them join in one diagram.

## GCP 4. Scan

**Scan now** signs in, then reads each project in turn. The scan page counts projects, and the log has one line per project:

```text
Signing in to GCP as nerdpoll-reader@lab-network-01.iam.gserviceaccount.com with Lab GCP.
Signed in.
lab-locked-01: could not be read: PERMISSION_DENIED: Required 'compute.networks.list' permission for 'projects/lab-locked-01'. NerdPoll keeps what it found there before.
lab-network-01: 8 resources (2 VPC networks, 3 subnets, 1 Cloud Router, 2 VPN gateways, 3 VPN tunnels, 1 VLAN attachment, 2 forwarding rules).
Done: 1 project of 2 read, 8 resources, 8 new.
```

A project that cannot be read is logged when NerdPoll reaches it; the counts of the projects read come at the end. A project counts as read only when every one of its lists was read. When Google throttles a call, NerdPoll waits and tries it again, up to three times.

## How GCP resources become devices

| In GCP | In NerdPoll |
| --- | --- |
| VPC network | A device with the platform **GCP VPC router** and the role router, in the region `global`. Its routing mode, MTU, and subnet mode are on its Cloud card. |
| Subnet | An interface of its VPC router, named `<region>/<subnet>`, such as `us-central1/app`. It holds the subnet's gateway address and, for IPv6, the subnet's prefix. Its description names its range and secondary ranges. Its VRF is the VPC network's name. |
| Cloud Router | A device with the platform **GCP Cloud Router** and the role router. Each router interface holds its link-local address. Its BGP AS, network, and Cloud NAT gateways are on its Cloud card, with its best routes. Its BGP sessions are its **Routing peers**, learned by **GCP**, with the state Google reports. |
| HA VPN gateway | A device with the role gateway, with an interface per gateway interface (`interface 0`, `interface 1`) holding its public address, and an interface per tunnel. |
| Classic VPN gateway | A device with the role gateway. Its public address, from its forwarding rule, is on an interface named `public`. |
| VPN tunnel | An interface of its gateway, named after the tunnel, up when the tunnel is established. |
| VLAN attachment | A device with the platform **GCP VLAN attachment** and the role gateway, with an interface `VLAN <tag>`. Its type, bandwidth, partner, and both BGP addresses are on its Cloud card. |
| Forwarding rule | A device with the role load balancer (or endpoint, for Private Service Connect), holding its address on its subnet's interface, or on `public` for an external rule. A Classic VPN gateway's rules give the gateway its address and are not devices. |
| VM instance | A device with the role server, with one interface per network interface, up when the instance runs. Only with **Include VM instances**. |

Every device shows a **Cloud** card: the resource ID (its path from `projects/` on), the **Project**, the **Region or zone**, and what GCP says about it. The vendor is Google Cloud and **Read by** is GCP. NerdPoll matches resources by their resource ID; a resource that is gone from a project NerdPoll read is removed.

### GCP links

Links in a GCP network are what GCP states, drawn solid, of kind **Cloud**.

- A forwarding rule or VM instance in a subnet links to the VPC router on that subnet's interface.
- A Cloud Router, VPN gateway, or Private Service Connect endpoint links to its VPC network.
- An active VPC peering links the two VPC routers, labeled **VPC peering**. A peering that is not active is not a link.
- A VPN tunnel links its gateway to the far end, labeled **IPsec tunnel**: to the peer GCP gateway, to the external VPN gateway (an external device named after it, with the interface the tunnel uses), or, for a Classic VPN tunnel, to an external device named by the peer's address.
- A Cloud Router interface links to the tunnel's gateway (**BGP over IPsec**) or to the VLAN attachment it uses.
- A VLAN attachment links to the customer's router, an external device named by its address, labeled **Interconnect VLAN** and the tag.

A VPC network in a project the scan did not read becomes an external device named with its project. A Cloud Router's BGP peers have link-local addresses, so NerdPoll draws them through the tunnel or attachment they use, and does not add a device for each one, unless a polled router is the other end: see [Hybrid links](#hybrid-links).

## Projects that cannot be read

A project fails when the service account has no role there, the Compute Engine API is not enabled in it, the project ID is wrong, or Google cannot be reached or throttles too long. NerdPoll logs the error, skips the project, and keeps the devices it found there before. The scan fails only when NerdPoll cannot sign in, or when no project can be read. See [Troubleshooting](troubleshooting.md#gcp-scans).

## Hybrid links

A cloud network meets your own network at a VPN tunnel or a private circuit. NerdPoll draws that join when it holds both ends: the cloud gateway from a cloud scan, and the router at your end from a device scan. Nothing new is read for it, from a device or a cloud: the joins are worked out from what the scans stored, each time a page or a diagram asks for them, so a scan of either side updates them.

### How the joins work

| The cloud side | Your side | What NerdPoll draws |
| --- | --- | --- |
| A link whose far end is an address: a VPN tunnel's customer gateway (AWS), local network gateway (Azure), or external VPN gateway or peer (GCP); a Direct Connect, ExpressRoute, or Interconnect customer router | The one polled device that has that address on an interface, or as its management address | The link ends on that device, on the interface that holds the address, instead of on an external device named by the address. Solid, labeled as the cloud labels it (**IPsec tunnel**, **ExpressRoute VLAN 200**, ...). |
| A BGP session of a cloud gateway or router: an AWS VPN tunnel with dynamic routing or a Direct Connect virtual interface, an Azure IPsec connection with BGP or an ExpressRoute peering, a GCP Cloud Router peer | A polled router's BGP peer at the cloud side's address, with the session's far address on the router, and the cloud side's AS where both know it | A link from the cloud gateway to the router's interface that holds the far address (a tunnel interface, for a VPN), labeled `BGP AS n` and drawn dashed like every BGP link. The router's routing peer links to the cloud gateway's page. |

Matching is by exact address only.

- A link-local address (`169.254.0.0/16`, `fe80::/10`) is never matched on its own: tunnel inside addresses are reused across tunnels and clouds. A BGP session on one matches only together with the AS (the router's peer names the cloud side's AS) or with the outside address of the tunnel the session runs over (the tunnel's far end is on the same router). For a GCP Cloud Router, NerdPoll follows the router's interface to its tunnel for the outside address.
- A BGP session drawn between the same two interfaces as its tunnel (an Azure gateway whose BGP address is the local network gateway's) is drawn once, as the tunnel.
- A link-local customer address on a circuit (common on Interconnect and Direct Connect) is joined through the BGP session only.

### Ambiguous matches

When NerdPoll cannot settle a match, it draws neither candidate and says so in the log of the next scan of either network. A routing peer it could not settle links to no device, and the router's link stays drawn to the bare address as before.

- An address that two polled devices have: `core-tgw vpn-… tunnel 1 (IPsec tunnel) ends at 203.0.113.46, an address of 2 polled devices: rtr-a, rtr-b. Not drawn.`
- A router's peer that fits two cloud sessions equally, such as the same inside address and AS on an AWS tunnel and a GCP Cloud Router: `wan-rtr1's BGP peer 169.254.10.1 (AS 64512) matches 2 cloud BGP sessions: core-tgw (vpn-… tunnel 2, AS 64512), cr-central (if-tunnel-0, AS 64512). Not drawn.` Where one session has more evidence, such as the tunnel's outside address as well as the AS, that one is drawn.
- A cloud session that fits peers on two polled devices.

Each scan also logs the devices in other networks that its network is joined to, such as `Hybrid links: joined to core-tgw (AWS), ha-vpn-central (GCP) in other networks.`

To settle an ambiguous inside address, give the two clouds different AS numbers, or scan the router that has the tunnel's outside address.

### Hybrid links in diagrams

Each network is still one NerdGram diagram:

- A cloud network's diagram shows the router at its edge, named as in its own network's diagram (such as `wan-rtr1`), with its platform, role, and management address, in place of the external customer gateway.
- A terrestrial network's diagram shows the cloud gateway at its edge (such as `core-tgw`, platform **AWS Transit Gateway**).

A scan pushes only its own network's diagram, so the other network's diagram shows a new join at its next push. To see both as one picture, a NerdGram connection can also send a [combined diagram](nerdgram.md#combined-diagrams) of the networks you choose, in which the tunnels and BGP sessions join the real devices on both sides.

### IKE settings of VPN tunnels

Each scan also stores what the cloud side of every IPsec tunnel asks for in IKE (phase 1): the IKE versions, encryption, integrity (the PRF too), Diffie-Hellman groups, and RFC 9370 additional key exchanges. NerdPoll reads them from calls it already makes, so the IAM policy, the Reader role, and the GCP role are unchanged:

- **AWS**: each tunnel's `IkeVersions`, `Phase1EncryptionAlgorithms`, `Phase1IntegrityAlgorithms`, `Phase1DHGroupNumbers`, and `Phase1AdditionalKeyExchanges`, from `DescribeVpnConnections`. The adapter copies them value by value; the tunnel's `PreSharedKey` and the `CustomerGatewayConfiguration` are never copied. A list the tunnel leaves empty takes AWS's default.
- **Azure**: the connection's `connectionProtocol` (IKEv2 when unset) and the IKE half of its first custom IPsec/IKE policy (`ikeEncryption`, `ikeIntegrity`, `dhGroup`), from Resource Graph. A connection with no custom policy takes Azure's default offers.
- **GCP**: the tunnel's `ikeVersion`. Google's documented ciphers for that version stand in for the rest.

Where a tunnel sets nothing, the provider's documented defaults are used and marked **provider defaults** on the [Cloud tunnels](crypto.md#vpns-checked-from-both-ends) view. NerdPoll names them as the [crypto inventory](crypto.md) does:

| Defaults | Encryption | Integrity and PRF | Groups | Where they come from |
| --- | --- | --- | --- | --- |
| AWS | AES-CBC-128, AES-CBC-256, AES-GCM-16-128, AES-GCM-16-256 | SHA1, SHA2-256, SHA2-384, SHA2-512 | 2, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24 | IKEv2 and IKEv1. The values a tunnel allows, as the EC2 API's `VpnTunnelOptionsSpecification` lists them (AWS also allows group 35, ML-KEM-512, which NerdPoll counts only where a tunnel sets it). [Tunnel options for your Site-to-Site VPN connection](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPNTunnels.html) |
| Azure | AES-CBC-256, AES-CBC-128, 3DES | SHA1, SHA2-256 | 2 | A route-based gateway's main mode offers. [About VPN devices and IPsec/IKE parameters](https://learn.microsoft.com/azure/vpn-gateway/vpn-gateway-about-vpn-devices) |
| GCP IKEv2 | AES-GCM-16-128, AES-GCM-16-192, AES-GCM-16-256, AES-CBC-128, AES-CBC-192, AES-CBC-256, 3DES | SHA1, MD5, SHA2-256, SHA2-384, SHA2-512 | 14, 23, 24, 5, 15, 16, 18, 2, 22, 19, 20, 21, 31 | [Supported IKE ciphers](https://cloud.google.com/network-connectivity/docs/vpn/concepts/supported-ike-ciphers) |
| GCP IKEv1 | AES-CBC-128 | SHA1 | 2 | [Supported IKE ciphers](https://cloud.google.com/network-connectivity/docs/vpn/concepts/supported-ike-ciphers) |

A crypto scan with UDP of the tunnel's peer address reads the other end. [VPNs checked from both ends](crypto.md#vpns-checked-from-both-ends) compares the two.

## Security

- The secret access key and the external ID are encrypted at rest like every NerdPoll secret, with the column as associated data. The API returns only whether each is set. See [Security](security.md).
- NerdPoll never stores, returns, or logs a VPN pre-shared key. AWS returns the keys in `DescribeVpnConnections`; the adapter copies only the fields it needs (the IDs, the state, each tunnel's outside address and status, and its phase 1 IKE settings), and a test checks that no key reaches the database, the API, or the log.
- A Direct Connect virtual interface carries its BGP MD5 key (`authKey`), on the interface and on each BGP peer. The adapter copies a virtual interface field by field and leaves the key out, and a test checks it.
- NerdPoll sets no custom endpoint: the AWS SDK picks each region's public endpoint, over TLS.
- The Azure client secret is encrypted at rest the same way. The API returns the tenant and application IDs, which are not secrets, and only whether the client secret is set.
- Resource Graph returns whole resources, and some hold key material: a connection's shared key, an ExpressRoute authorization key, a circuit's service key, a VM's admin password. The Azure adapter removes every property whose name is a key, secret, or password as each row arrives, before anything else sees it, and a test checks that none reaches the database, the API, or the log.
- The GCP service account's private key is encrypted at rest the same way. NerdPoll keeps no other field of the key file. The API returns the service account's email and project, which are not secrets, and only whether the key is set. The key signs one token request, with the read-only Compute Engine scope; the token is kept in memory for the scan and never stored.
- The Compute Engine API returns some key material: a VPN tunnel's shared secret and its hash, a Partner Interconnect pairing key, a Cloud Router's BGP MD5 keys. The GCP adapter removes them as each item arrives, with the same rule as the Azure adapter, and a test checks that none reaches the database, the API, or the log.
- Tests and the acceptance lab never call AWS, Azure, or GCP. They use a fake AWS account, a fake Azure tenant, and a fake GCP service account, or canned responses through each SDK's request handler, HTTP client, or fetch. Their keys are made at run time; none is committed.

## See also

- [Discovering networks](discovery.md)
- [Sending diagrams to NerdGram](nerdgram.md)
- [Security](security.md)
- [HTTP API](api.md)

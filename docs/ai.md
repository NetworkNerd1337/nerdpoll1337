# AI identification

Let an AI model suggest what the hosts are that NerdPoll does not poll. The model runs on your own computer or at a cloud provider you choose.

[Back to the documentation](README.md)

## Contents

- [What it does](#what-it-does)
- [Choose a provider](#choose-a-provider)
- [Set up Ollama](#set-up-ollama)
  - [Install it and get a model](#install-it-and-get-a-model)
  - [Connect NerdPoll](#connect-nerdpoll)
  - [Which model](#which-model)
  - [Ollama on another computer](#ollama-on-another-computer)
  - [Keep Ollama off its cloud](#keep-ollama-off-its-cloud)
- [Set up another local server](#set-up-another-local-server)
- [Set up a cloud provider](#set-up-a-cloud-provider)
  - [Get a key](#get-a-key)
  - [Connect NerdPoll to it](#connect-nerdpoll-to-it)
  - [What it costs](#what-it-costs)
- [Settings](#settings)
- [Identify hosts](#identify-hosts)
  - [Which hosts it lists](#which-hosts-it-lists)
  - [Ask the model](#ask-the-model)
- [Decide](#decide)
- [Where accepted names show](#where-accepted-names-show)
- [What is sent](#what-is-sent)
- [How far to trust it](#how-far-to-trust-it)
- [Turn it off](#turn-it-off)
- [Troubleshooting](#troubleshooting)
- [See also](#see-also)

## What it does

Discovery and crypto scans find hosts that NerdPoll cannot poll: a phone a switch reports, a printer on an access port, a server that takes no SNMP or SSH sign-in. NerdPoll knows their addresses, but not what they are.

It still learned something about them: what a neighbor says of them, the maker in a MAC address, a certificate's names, an SSH banner. AI identification gives those clues to a model and asks what the host is.

| It does | It does not |
| --- | --- |
| Suggest a maker, a product, an operating system, and a type | Decide anything: a suggestion counts only after you accept it |
| Say which clues it goes by, or that it cannot tell | Say what cryptography a host uses: that comes from the scan alone |
| Name accepted hosts on the Map, in Devices, in NerdGram, and in the migration plan | Change the CBOM, the findings, or the policies |
| Mark those names as identified by AI | Make a host a polled device |
| Use what is stored | Send a packet to any host |

It is **off** until an administrator turns it on. While it is off, NerdPoll works as it does without it, and nothing is sent to any model. You can still see the hosts, and name them yourself: see [Unknown hosts](features.md#unknown-hosts).

## Choose a provider

| Provider | Where it runs | You need |
| --- | --- | --- |
| **Ollama** | Your own computer | About 20 GB of free disk and 32 GB of memory, or 37 GB of disk and 64 GB of memory |
| **Other local server** | Your own computer: LM Studio, llama.cpp, vLLM, and others with the OpenAI API | A model the server runs |
| **Anthropic** | Anthropic's cloud | An API key with credit |
| **OpenAI** | OpenAI's cloud | An API key with credit |
| **xAI** | xAI's cloud | An API key with credit |

- **Local** keeps the clues on your network and costs nothing for each question. It is slower: expect from seconds to a minute or more for each host.
- **Cloud** needs no strong computer and makes fewer mistakes. The clues leave your network, and the provider bills each question.

You can change the provider at any time. Each one keeps its own key and model.

## Set up Ollama

[Ollama](https://ollama.com) runs models on a Mac, Linux, or Windows computer.

### Install it and get a model

1. Install Ollama from [ollama.com/download](https://ollama.com/download) and start it. On Ubuntu or Debian:

   ```bash
   curl -fsSL https://ollama.com/install.sh | sh
   ```

2. Download a model. For a computer with 64 GB of memory:

   ```bash
   ollama pull qwen4:35b-a3b
   ```

   For 32 to 48 GB:

   ```bash
   ollama pull qwen3.8:27b
   ```

3. Check that it answers. This lists the models you have:

   ```bash
   curl -fsS http://localhost:11434/api/tags
   ```

On a Mac, run Ollama on the Mac itself, not in a container. A container on a Mac cannot use the graphics cores, so a model in one is far slower.

### Connect NerdPoll

1. Open **Settings & outputs** › **AI identification** and choose **Set up**.
2. Choose **Ollama**.
3. Enter the address. It depends on where NerdPoll runs:

   | NerdPoll runs | Address |
   | --- | --- |
   | On the same computer, without Docker | `http://localhost:11434` |
   | In Docker on the same computer | `http://host.docker.internal:11434` |
   | On another computer | `http://<Ollama's address>:11434`, with **Allow plain HTTP to this server** |

4. Choose **Load models**, then the model.
5. Choose **Test**. NerdPoll asks about a made-up host and shows the answer and how long it took.
6. Choose **Save and turn on**.

![The setup dialog: five providers to choose from, two that stay on your network and three that leave it, and the steps to install Ollama with commands to copy](images/ai-setup.png)

In Docker, `localhost` is the container itself. `host.docker.internal` is the computer it runs on:

- **Docker Desktop** (Mac and Windows) knows the name without any setup.
- **Docker on Linux** needs it in the Compose file. NerdPoll's own `compose.yaml` has it. In your own file, add this to the service:

  ```yaml
  extra_hosts:
    - "host.docker.internal:host-gateway"
  ```

On Linux, Ollama must also accept connections from the container, which counts as another computer. Do the Linux steps in [Ollama on another computer](#ollama-on-another-computer).

### Which model

What matters most here is that a model says "I cannot tell" rather than makes up an answer. A benchmark called AA-Omniscience measures that. Its rates, as published in December 2026:

| Model | Memory | Answers made up | Notes |
| --- | --- | --- | --- |
| `qwen4:35b-a3b` | 64 GB | About 20% | **Recommended.** Fast for its size, 37 GB to download |
| `qwen3.8:27b` | 32 to 48 GB | 29% to 65% | About 19 GB to download. The rate depends on how long it may think |

The benchmark asks general questions, not about network hosts, so take it as a guide. NerdPoll's own checks do not depend on it: see [How far to trust it](#how-far-to-trust-it).

NerdPoll asks each model to think before it answers when the model can. That makes an answer slower and better.

### Ollama on another computer

Ollama accepts connections only from its own computer at first. To let NerdPoll in, set `OLLAMA_HOST` on the computer Ollama runs on.

**Linux**

1. Open the service's own settings:

   ```bash
   sudo systemctl edit ollama.service
   ```

2. Add these lines and save:

   ```ini
   [Service]
   Environment="OLLAMA_HOST=0.0.0.0:11434"
   ```

3. Restart it:

   ```bash
   sudo systemctl daemon-reload
   ```

   ```bash
   sudo systemctl restart ollama
   ```

**Mac**

1. Set the variable:

   ```bash
   launchctl setenv OLLAMA_HOST "0.0.0.0:11434"
   ```

2. Quit Ollama and open it again. The variable is gone after the Mac restarts, so set it again then.

**Windows**

1. Quit Ollama.
2. Add a user environment variable `OLLAMA_HOST` with the value `0.0.0.0:11434`.
3. Start Ollama again.

Ollama has no sign-in of its own. Anyone who can reach the port can use it. Allow only NerdPoll's address in the firewall, for example on Ubuntu:

```bash
sudo ufw allow from 192.0.2.10 to any port 11434 proto tcp
```

### Keep Ollama off its cloud

Ollama also offers models that run in its cloud, with names such as `name:cloud`. NerdPoll marks them in the list and refuses to ask one until you confirm that clues may leave your network.

To turn that cloud off altogether, put this in `~/.ollama/server.json` on the computer Ollama runs on, and restart Ollama:

```json
{ "disable_ollama_cloud": true }
```

The environment variable `OLLAMA_NO_CLOUD=1` does the same.

## Set up another local server

Any server with the OpenAI chat API works: `/v1/models` and `/v1/chat/completions`.

| Server | Usual address |
| --- | --- |
| LM Studio | `http://localhost:1234` |
| llama.cpp (`llama-server`) | `http://localhost:8080` |
| vLLM | `http://localhost:8000` |

1. Start the server with a model loaded. In LM Studio, open **Developer** and start the server.
2. In **Set up AI identification**, choose **Other local server**.
3. Enter the address without `/v1`. NerdPoll adds it. From Docker, use `host.docker.internal` in place of `localhost`.
4. If the server asks for a key, enter it. NerdPoll sends it as a bearer token.
5. Choose **Load models**, **Test**, then **Save and turn on**.

Give the model a context of at least 16,384 tokens, so that the clues, its thinking, and its answer fit.

## Set up a cloud provider

### Get a key

| Provider | Where keys are made |
| --- | --- |
| Anthropic | [platform.claude.com/settings/keys](https://platform.claude.com/settings/keys) |
| OpenAI | [platform.openai.com/api-keys](https://platform.openai.com/api-keys) |
| xAI | [console.x.ai](https://console.x.ai) |

- An API key is not the same as a subscription to the provider's chat app. The API account needs credit of its own.
- Make a key for NerdPoll alone, so you can revoke it without touching anything else.
- Set a monthly limit at the provider if it offers one.

### Connect NerdPoll to it

1. Open **Settings & outputs** › **AI identification** and choose **Set up**, or **Change setup**.
2. Choose the provider and paste the key. NerdPoll encrypts it and never shows it again.
3. Keep the suggested model, or choose **Load models** for the others.
4. Choose **Test**. Only a made-up host is sent.
5. Read **These clues leave your network** and tick **I may send this information there**. NerdPoll records who confirmed it and when.
6. Choose **Save and turn on**.

The computer NerdPoll runs on must reach the provider over HTTPS, port 443:

| Provider | Host | What NerdPoll asks of it |
| --- | --- | --- |
| Anthropic | `api.anthropic.com` | Claude Opus 5.6 needs an account with 30-day data retention. When a model declines a question, Anthropic may answer it with another Claude model. The host's details name the model that answered. |
| OpenAI | `api.openai.com` | NerdPoll asks OpenAI not to store the question or the answer (`store: false`). |
| xAI | `api.grok.com` | The same `store: false`. |

Each provider's own terms say what it keeps, and for how long. Read them before you confirm.

### What it costs

Prices for one million tokens in US dollars, as published in December 2026. Check the provider's page before you rely on them.

| Model | Read | Written | Note |
| --- | --- | --- | --- |
| `claude-opus-5-6` | $4.00 | $20.00 | Recommended |
| `claude-haiku-5-5` | $0.10 | $0.50 | Lowest cost |
| `gpt-6.3-astra` | $8.00 | $40.00 | Recommended |
| `gpt-6-luna` | $0.10 | $0.50 | Lowest cost |
| `grok-4.7` | $2.00 | $6.00 | Recommended |

A question is often one to three thousand tokens to read. The answer, with the model's thinking, varies more. As an example, 100 hosts at 2,000 tokens read and 1,000 written each cost about $2.80 with `claude-opus-5-6` and about $0.07 with `claude-haiku-5-5`.

**Earlier runs** on the **Unknown hosts** tab shows the tokens each run really took.

## Settings

They are in **Set up AI identification**, step 4.

| Setting | Default | What it does |
| --- | --- | --- |
| **Send host and domain names** | On | Names in certificates and banners often say what a host is. Off, they are left out, and more hosts stay unknown. |
| **Send VLAN names and port descriptions** | Off | What your network calls the switch port and the VLAN a host is on, such as `Lobby printer`. It is often the only clue to a host that runs no server. |
| **Ask after each discovery scan** | Off | NerdPoll asks about neighbors and hosts on switch ports that no model has looked at yet when a discovery scan ends. |
| **Ask after each crypto scan** | Off | The same for the hosts a crypto scan found. With both off, NerdPoll asks only when an administrator does. |
| **Most hosts at a time** | 50 | How many hosts one run asks about, 1 to 1000. It limits the time, and the bill. |
| **Seconds to wait for an answer** | 180 | 10 to 290. A large model on a small computer needs longer. |

Only an administrator can see or change them. **Draw identified hosts** is on **Devices** › **Unknown hosts**, because it covers every name, not only those of a model.

## Identify hosts

Open **Devices** › **Unknown hosts**.

### Which hosts it lists

It lists every address NerdPoll knows of and polls no device at, with how it was found:

| Found by | What it is | You need |
| --- | --- | --- |
| **Neighbor** | A polled device reported it over CDP or LLDP, with an address | Nothing more |
| **Switch port** | A switch learned it on an access port, and an ARP table has its address | [**Collect endpoints**](discovery.md#endpoints) on the network |
| **Answers TCP** | It answered on a management port (22, 443, or 830) in a discovery scan, and took no SNMP or SSH sign-in | Nothing more |
| **Crypto scan** | A crypto scan found TLS, SSH, or IKE at it | [Crypto scans](crypto.md) allowed on the network |

- A host found in several ways is listed once, with all of them.
- For a neighbor or a host on a switch port, the row names the switch, the port, and the VLAN.
- An address on a polled device's own interface belongs to that device, or to each device that has it. It is listed only where a crypto scan found it, and is never asked about.
- A neighbor without an address is not listed.
- An [access point](discovery.md#access-points) of a wireless controller NerdPoll polls is not listed: the controller says what it is.
- A host leaves the list when NerdPoll polls it, or no longer finds it. One that answered TCP is kept as long as the [endpoint retention](discovery.md#how-many-endpoints-are-kept-and-for-how-long) says.

**CBOM** › **Unknown hosts** is the same list with only the hosts crypto scans found. That tab is there while AI identification is on.

### Ask the model

1. Choose a network and how the hosts were found, or keep all of them.
2. Choose **Clues** on a host to read what NerdPoll knows about it. **See what is sent** shows the whole question, word for word.
3. Choose **Identify**. NerdPoll says how many hosts it asks about and where the clues go. To ask about one host alone, choose **Identify this host** under its clues.
4. Follow the progress. You can leave the page, and **Stop** ends the run. What it learned stays.

**Too little to go by:** a run leaves out a host with no clue to what it is, such as a phone with a made-up MAC address. Asking would only bring a guess, and a bill. A run asks first about the hosts with the most clues.

**Never asked about:**

- a host named by hand, or by **Correct**, or from an IP plan. **Forget** the name first to ask a model;
- a host that a checked [IP plan of NerdGram](nerdgram.md#names-for-unknown-hosts) names. That name comes first, and it is never sent to a provider.

To get more clues:

- turn on **Send VLAN names and port descriptions**;
- turn on **Collect endpoints** for the maker in each MAC address;
- run a crypto scan of the host's network.

![The Unknown hosts tab of Devices: how many hosts wait, a neighbor accepted as a Synology DiskStation, and a printer named from the description of its switch port, with buttons to accept, correct, or reject](images/ai-hosts.png)

| Status | What it means |
| --- | --- |
| **Not asked yet** | No model has looked at it |
| **To decide** | A suggestion waits for you |
| **Could not tell** | The model says that the clues are too few. That is a good answer |
| **No answer** | The provider failed, or answered in a form NerdPoll cannot use. The next run asks again |
| **Accepted** | You accepted or corrected it |
| **Rejected** | You turned it down. NerdPoll does not ask again by itself |

**Ask again** asks once more about the hosts nobody has decided on, for example after you change the model.

An assistant can do this too, over [MCP](mcp.md): `list_unknown_hosts` and `identify_hosts`. Accepting a suggestion is left to people.

## Decide

| Button | What it does |
| --- | --- |
| **Accept** | Takes the suggestion as it is |
| **Correct** | Opens the maker, product, operating system, and type for you to change, then accepts them |
| **Reject** | Turns it down |
| **Forget** (under **Clues**) | Deletes the suggestion and the decision, so the host counts as not asked yet |

Tick several suggestions, or all on the page, for **Accept selected** and **Reject selected**.

A corrected name is yours, not the model's: it is marked `named by` and your user name.

Each decision is in the [audit log](users.md#audit-log), with who made it.

When a later scan finds something else at the address, the host shows **Clues changed since**. Look at it again: it may be another host now. If NerdPoll polls the address later, the polled device takes the place of the accepted name.

## Where accepted names show

The name of a host NerdPoll does not poll is always marked with who or what gave it, so nobody takes it for something NerdPoll polled. That is `identified by AI`, `named by` and the user, or `from the IP plan` and its name.

| Place | What it shows |
| --- | --- |
| [**Map**](features.md#map) | A neighbor gets its name and a mark: **AI**, or **ID** for a name given by hand or from a plan. A host on a switch port is drawn on that port with a dashed line. **Show identified hosts** leaves those out |
| **A device's page** | The name and its mark, such as **Identified by AI**, beside the neighbor or the endpoint. It opens the host, where you can change it |
| [**NerdGram's diagrams**](nerdgram.md#devices) | `Synology DiskStation (identified by AI)` as the host's platform, after what the host reported itself. A name given by hand says `(named by hand)`, without the user |
| [**The topology**](api.md#topology-links) and HTTP feeds | The field `identified` on the far end of a link |
| [**The migration plan**](cbom.md#move-many-at-once) | One platform for hosts with the same name, marked **Identified, not polled**. The plan's CSV has the column **Identified as (not polled)** |

![The Map of an office network: a switch NerdPoll polls, a neighbor named files with Synology DiskStation under it, and a network printer on a dashed line from its switch port, both with an AI mark that the legend explains](images/ai-map.png)

- **Draw identified hosts**, under **Unknown hosts**, keeps them off the Map, NerdGram's diagrams, and the topology. The device's page and the migration plan keep the names.
- What a neighbor reported about itself stays as it is. The name stands beside it.
- A host on a switch port with no known port is listed, but not drawn.
- NetBox, Prometheus, Ansible, and the change history hold only what NerdPoll polled.

## What is sent

One question for each host, with:

- its open ports, their services, and the TLS versions they take;
- its certificates' subject, issuer, key type, length of validity, and names;
- its SSH banner and the types of its host keys;
- which mail, directory, or database protocol it speaks, and that it answers IKE;
- what a polled neighbor learned of it over CDP or LLDP: platform, name, and capabilities;
- the first half of its MAC address, which names the maker of the network card, or that the address was made up by software;
- which management ports answered, when a discovery scan is all that found it;
- only with **Send VLAN names and port descriptions** on: the description of its switch port, and the name of its VLAN.

**Never sent:**

- the host's IP address, and any other IP address in the text: `<address>` stands in its place;
- a whole MAC address, an e-mail address, or a serial number;
- the name of your network, site, or devices, other than what the host itself, a neighbor, or a port's description says;
- a password, SNMP community, private key, or any stored credential;
- a configuration backup.

With **Send host and domain names** off, host and domain names are taken out too. A name inside other text, such as a company name in a certificate, stays.

A cloud provider sees the address your network reaches the internet with, as every website does.

In a [cluster](distributed.md), only the master in charge asks. An HA master holds a copy of the settings and the encrypted key, so it can go on after a takeover.

## How far to trust it

A model can be wrong and sure of itself. NerdPoll is built so that this does little harm:

- **Named in the clues** means that the maker or the product stands in the clues the answer goes by. NerdPoll checks that itself.
- **Model's guess** means that no clue names it. Check such a suggestion before you accept it.
- **Confidence** is what the model says about itself. Do not rely on it alone.
- **A suggestion without a real clue** behind it counts as **Could not tell**.
- **Text from hosts is not trusted.** Someone could write instructions into a certificate or a banner. The model is told to ignore them, has no tools, and can change nothing. The worst it can do is suggest a wrong name, which waits for you.

## Turn it off

Choose **Turn off** on the card. A run under way stops, and nothing more is sent. **Every name you accepted stays**, wherever it shows. **Devices** › **Unknown hosts** stays too, without the suggestions, and you can name hosts there by hand.

Your settings, and suggestions nobody decided on, are kept for when you turn it on again. To delete them:

- **Forget all suggestions** on the card deletes every suggestion and every decision on one. Names given by hand, by **Correct**, or from an IP plan stay.
- **Forget the stored key** in the setup deletes a key. Delete it at the provider too.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `Could not connect to Ollama ... (ECONNREFUSED)` | Check that Ollama runs. From Docker or another computer, it must accept connections from the network: see [Ollama on another computer](#ollama-on-another-computer). |
| `NerdPoll runs in a container, where localhost is the container itself` | Use `http://host.docker.internal:11434`. |
| `Could not connect ... (ENOTFOUND)` with `host.docker.internal` | Docker on Linux does not know the name. Add `extra_hosts`: see [Connect NerdPoll](#connect-nerdpoll). |
| `url: Use an https:// address, or turn on Allow plain HTTP` | The server is on another computer. Tick **Allow plain HTTP to this server**, on a network you control. |
| `It answered, but has no model yet` | Download one with `ollama pull`, then choose **Load models** again. |
| The answer takes too long | Raise **Seconds to wait for an answer**, or choose a smaller model. The first question also loads the model, which can take a minute. |
| `did not recognize the sample host` | The model works, but is weak at this. Try a larger one. |
| `not in the form NerdPoll needs` | The model does not follow a fixed form of answer. Choose another. |
| `refused the API key (HTTP 401)` | The key is wrong or revoked. Make a new one and paste it. |
| `a rate limit, or no credit left` | Add credit at the provider, or wait and run it again. |
| `Stopped after 3 hosts in a row` | The provider or the model keeps failing. The message has the reason. Fix it and run again: hosts already done stay done. |
| A host on your network is not listed | NerdPoll has no address for it. Turn on **Collect endpoints** in its network, and see that a router in the scan has it in its ARP table. |
| An accepted host is not on the Map | Check **Draw identified hosts** and **Show identified hosts**. A host that only answers TCP has no known switch port, so nothing says where to draw it. |
| Many hosts say **Could not tell** | Their clues are few. Turn on **Send VLAN names and port descriptions**, scan more ports, turn **Send host and domain names** on, or give NerdPoll credentials so that it polls them. |

## See also

- [CBOM](cbom.md): the migration plan that uses the names.
- [Discovering networks](discovery.md) and [Crypto inventory](crypto.md): the scans the clues come from.
- [Security](security.md#ai-identification): how keys and questions are handled.
- [HTTP API](api.md#ai-identification): the routes.

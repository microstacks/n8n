# StackHub Models in n8n

Models is included in the n8n stack. On first visit, the router sends you to
**Models**. Select **Continue with ChatGPT**, approve the device sign-in on
OpenAI's verification page, then choose a default model and continue to n8n.
ChatGPT access requires a plan with Codex access. You can also continue without
a model and return to `/models` later.

Add **StackHub Models** to a workflow and give it a prompt, or import
[Try StackHub Models](../workflows/stackhub-models.json). The action uses the
default selected in Models and returns text. No separate model picker or
OpenAI credential is required in n8n. Existing workflows using n8n's own
provider nodes retain their original settings. The separate n8n Chat Hub
picker is disabled; its browser routes open the Models page instead.

The action sends Chat Completions requests to `http://127.0.0.1:18193/v1`.
The Assistant initially follows that default via a separate private endpoint with an
automatically generated service token for tool calls. It never needs an
OpenAI API key. Caddy only publishes the Models setup UI, not either API. Use this
stack locally or through a private SSH tunnel. Anyone allowed to run
workflows on this instance can use its configured model.

To change just the workflow-building Assistant, open **Instance settings >
Assistant > Model**. Pick a model from the connected ChatGPT account, or choose
**StackHub default** to follow the default again. The Assistant's choice is
instance-wide and does not update the model used by the **StackHub Models**
workflow node. No provider key or setup wizard is required to switch models.

This stack packages Models from
[StackHub Models](https://github.com/Stackhub-cloud/models/tree/f24f0bd39236687af7b356d53223db0da3d7acec).
The pinned Codex runtime downloads automatically on first start and is
cached in the Models volume. That volume also holds model connections and
the default choice; it is separate from the existing n8n volumes.

## n8n Assistant workflow builder

StackHub Models supplies the model and returns function calls to n8n. n8n
keeps control of workflow actions and approvals. The Codex process does not
get a shell or the n8n application's credentials.
Independent requests use separate Codex turns, so one waiting for a tool
result does not occupy a running slot. A bounded queue absorbs bursts and
prioritizes tool continuations. Tool results can resume only their original call.

The Assistant's code workspace is separate from n8n's workflow Code node
runner. Deploy with the Stack build that supports the workspace adapter.
The private `/n8n/sandbox` child accepts the n8n Sandbox API and forwards it
through an attached connection to the local Stack controller. Only the Stack
controller talks to the outer Docker engine. It starts a fresh unprivileged
worker from the pinned n8n workspace image for each workspace and removes it
when the workspace closes. Workers have no network access, host mounts,
external volumes, or Docker socket.

Keep the Stack client machine running during the test. A client restart
requires reconnecting the controller before new workspaces can start. No
provider or sandbox key needs to be entered: n8n and the adapter receive a
local service token automatically. A fresh n8n database defaults to no web
search. An existing admin's Assistant settings are left unchanged.

Operators who already have a private external n8n Sandbox Service can
override this by passing its HTTPS `url`, tenant `key`, and optionally a
private SearXNG `searchUrl` to the configuration helper:

```sh
node scripts/configure-assistant-sandbox.mjs --docker-host tcp://127.0.6.7:1983 < /secure/path/sandbox.json
```

The helper stores the credential in the dedicated `n8n-assistant-sandbox`
volume, not the repo or manifest. On restart, n8n reads it as a read-only
mount.

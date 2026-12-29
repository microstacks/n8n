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
Caddy only publishes the Models setup UI, not the inference API. Use this
stack locally or through a private SSH tunnel. Anyone allowed to run
workflows on this instance can use its configured model.

This stack packages Models from
[StackHub Models](https://github.com/Stackhub-cloud/models/tree/f24f0bd39236687af7b356d53223db0da3d7acec).
The pinned Codex runtime downloads automatically on first start and is
cached in the Models volume. That volume also holds model connections and
the default choice; it is separate from the existing n8n volumes.

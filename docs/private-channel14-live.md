# Private Channel 14 live radio

On 076-567-3575, use **0 → 5** for Channel 14 live. This route does not change the public personal area, the Patriots archive on **0 → 1**, or the assistant on **0 → 2**.

After the `english-engine` release, snapshot the private `/0` menu, its whitelist and its selected announcement. Confirm key 5 is still free. Add an API extension at `/0/5` under the existing private menu, and mirror the owner's whitelist on the child itself. Use the existing body-authenticated POST callback configuration with the endpoint `/v1/technoline/ivr/channel14-live`; never place the callback secret in the URL. Do not announce key 5 until the child and its whitelist have been read back.

The callback selects the existing `voice-navigator` radio profile for this call only and hands off to the existing shared stream on `/7`. It needs the production router channel, a phone-enabled `voice-navigator` profile, and `CH14_RELAY_URL`; none should be changed to provision the private key. Read back the configuration and confirm on one call from the allowed number that 0 → 5 plays Channel 14 audio. This is separate from the archive.

To roll back, restore the previous private menu announcement and disable only the new `/0/5` child.

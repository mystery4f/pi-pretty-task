/**
 * Pin the zone the previews are rendered in.
 *
 * The panels print a clock, and a clock formats in the machine's zone: the committed
 * `docs/preview-frames.txt` was written in +08:00 and CI read it back as 09:11:58 on a
 * UTC runner, so the dump gate failed on geography rather than on wording. Every
 * preview entry point imports this first, so the images and the dump agree whatever
 * machine renders them.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

process.env.TZ = "UTC";

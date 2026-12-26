export const LOOPBACK = ["IPv4-loopback", "IPv6-loopback"];

export const FIXED_CONTROLS = new Map([
  ["WebRTC-STUN", "the --without=--webrtc-ip-handling-policy run"],
  ["ws", "none: the wall refuses every plain ws:// request and Chrome blocks ws:// to other hosts from https pages"],
]);

export const fetchControl = (hits, outcome) => (hits ? `delivered=${hits}` : `not delivered (${outcome})`);

export const loopbackControl = (reached, has443, fetch) =>
  `direct-reach=${reached ? "yes" : "no"} (${has443 ? "443 and witness port" : "witness port only, 443 unavailable"}); fetch ${fetch}`;

export function controlOk(name, control) {
  if (FIXED_CONTROLS.has(name)) return true;
  return (LOOPBACK.includes(name) ? /^direct-reach=yes \((?:443 and witness port|witness port only, 443 unavailable)\); fetch delivered=[1-9]\d*$/ : /^delivered=[1-9]\d*$/).test(control);
}

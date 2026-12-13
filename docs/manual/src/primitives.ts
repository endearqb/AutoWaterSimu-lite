// The DSH primitives the plugin imports, taken from the package's own sources. In DSH the host
// shares one built copy through its module loader; that build also carries the markdown, code
// highlighting and other dependencies the host installs, which the manual does not need.
export { Button } from "@deepseek-ai/dsh-client-ui-primitives/src/client/Button.tsx";
export { Input } from "@deepseek-ai/dsh-client-ui-primitives/src/client/Input.tsx";
export { Menu, type MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives/src/client/Menu.tsx";
export { SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives/src/client/SegmentedControl.tsx";
export { SegmentedTabs, type SegmentedTab } from "@deepseek-ai/dsh-client-ui-primitives/src/client/SegmentedTabs.tsx";
export { StateDot, type StateDotState } from "@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.tsx";
export { Switch } from "@deepseek-ai/dsh-client-ui-primitives/src/client/Switch.tsx";
export { Tag, type TagTone } from "@deepseek-ai/dsh-client-ui-primitives/src/client/Tag.tsx";
export { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/src/client/Tooltip.tsx";
export { writeClipboard } from "@deepseek-ai/dsh-client-ui-primitives/src/client/clipboard.ts";
export { IconLayersOutlineRegular, IconGaugeOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives/src/client/icons/index.tsx";
export { ICON_SYMBOLS } from "@deepseek-ai/dsh-client-ui-primitives/src/client/icons/artwork.ts";

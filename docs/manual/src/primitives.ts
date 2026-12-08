// The DSH primitives the plugin imports, taken from the package's own sources. In DSH the host
// shares one built copy through its module loader; that build also carries the markdown, code
// highlighting and other dependencies the host installs, which the manual does not need.
export { Button } from "@deepseek-ai/dsh-client-ui-primitives/src/Button.tsx";
export { Input } from "@deepseek-ai/dsh-client-ui-primitives/src/Input.tsx";
export { Menu, type MenuEntry } from "@deepseek-ai/dsh-client-ui-primitives/src/Menu.tsx";
export { SegmentedControl } from "@deepseek-ai/dsh-client-ui-primitives/src/SegmentedControl.tsx";
export { SegmentedTabs, type SegmentedTab } from "@deepseek-ai/dsh-client-ui-primitives/src/SegmentedTabs.tsx";
export { StateDot, type StateDotState } from "@deepseek-ai/dsh-client-ui-primitives/src/StateDot.tsx";
export { Switch } from "@deepseek-ai/dsh-client-ui-primitives/src/Switch.tsx";
export { Tag, type TagTone } from "@deepseek-ai/dsh-client-ui-primitives/src/Tag.tsx";
export { Tooltip } from "@deepseek-ai/dsh-client-ui-primitives/src/Tooltip.tsx";
export { writeClipboard } from "@deepseek-ai/dsh-client-ui-primitives/src/clipboard.ts";
export { IconLayersOutlineRegular } from "@deepseek-ai/dsh-client-ui-primitives/src/icons/index.tsx";
export { ICON_SYMBOLS } from "@deepseek-ai/dsh-client-ui-primitives/src/icons/artwork.ts";

"use client";

import {
    ToggleCardRow,
    type ToggleCardRowProps
} from "@app/components/ToggleCardRow";

export type PolicyAuthMethodRowProps = ToggleCardRowProps & {
    onToggle: (active: boolean) => void;
};

export function PolicyAuthMethodRow(props: PolicyAuthMethodRowProps) {
    return <ToggleCardRow {...props} />;
}

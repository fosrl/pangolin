import React from "react";
import { Body, Head, Html, Preview, Tailwind } from "@react-email/components";
import { themeColors } from "./lib/theme";
import {
    EmailContainer,
    EmailFooter,
    EmailGreeting,
    EmailHeading,
    EmailInfoSection,
    EmailLetterHead,
    EmailSection,
    EmailSignature,
    EmailText
} from "./components/Email";
import ButtonLink from "./components/ButtonLink";

export type ApprovalRequestedProps = {
    /** "user_device": a new device; "ai_app": access to an AI app. */
    type: "user_device" | "ai_app";
    orgName: string;
    /** The user who asked, as shown in the dashboard. */
    requester: string;
    /** Device name, for device approvals. */
    deviceName?: string;
    /** App name, for AI app approvals. */
    appName?: string;
    approvalsLink: string;
};

export const ApprovalRequested = ({
    type,
    orgName,
    requester,
    deviceName,
    appName,
    approvalsLink
}: ApprovalRequestedProps) => {
    const isDevice = type === "user_device";
    const previewText = isDevice
        ? `${requester} is waiting for approval of a new device in ${orgName}.`
        : `${requester} asked to use ${appName} in ${orgName}.`;

    const items: { label: string; value: React.ReactNode }[] = [
        { label: "Organization", value: orgName },
        { label: "Requested by", value: requester },
        isDevice
            ? { label: "Device", value: deviceName || "-" }
            : { label: "App", value: appName || "-" },
        { label: "Time (UTC)", value: new Date().toUTCString() }
    ];

    return (
        <Html>
            <Head />
            <Preview>{previewText}</Preview>
            <Tailwind config={themeColors}>
                <Body className="font-sans bg-gray-50">
                    <EmailContainer>
                        <EmailLetterHead />

                        <EmailHeading>
                            {isDevice
                                ? "Device Approval Requested"
                                : "AI App Approval Requested"}
                        </EmailHeading>

                        <EmailGreeting>Hi there,</EmailGreeting>

                        <EmailText>
                            {isDevice ? (
                                <>
                                    <strong>{requester}</strong> connected a new
                                    device to <strong>{orgName}</strong>. It
                                    can't reach any resources until an admin
                                    approves it.
                                </>
                            ) : (
                                <>
                                    <strong>{requester}</strong> asked to use{" "}
                                    <strong>{appName}</strong> in{" "}
                                    <strong>{orgName}</strong>. The app stays
                                    blocked on their devices until an admin
                                    approves the request.
                                </>
                            )}
                        </EmailText>

                        <EmailInfoSection
                            title="Request Details"
                            items={items}
                        />

                        <EmailSection>
                            <ButtonLink href={approvalsLink}>
                                Review Request
                            </ButtonLink>
                        </EmailSection>

                        <EmailText>
                            You get this email because you are an admin of{" "}
                            {orgName}. Admins can turn these emails off in the
                            organization settings.
                        </EmailText>

                        <EmailFooter>
                            <EmailSignature />
                        </EmailFooter>
                    </EmailContainer>
                </Body>
            </Tailwind>
        </Html>
    );
};

export default ApprovalRequested;

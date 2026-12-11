import React from "react";
import { Body, Head, Html, Preview, Tailwind } from "@react-email/components";
import { themeColors } from "./lib/theme";
import {
    EmailContainer,
    EmailFooter,
    EmailGreeting,
    EmailLetterHead,
    EmailSection,
    EmailSignature,
    EmailText
} from "./components/Email";
import ButtonLink from "./components/ButtonLink";

type IdentityApiKeyRotatedProps = {
    orgName: string;
    keysUrl: string;
};

export const IdentityApiKeyRotated = ({
    orgName,
    keysUrl
}: IdentityApiKeyRotatedProps) => {
    const previewText = `Your personal API key for ${orgName} was rotated`;

    return (
        <Html>
            <Head />
            <Preview>{previewText}</Preview>
            <Tailwind config={themeColors}>
                <Body className="font-sans bg-gray-50">
                    <EmailContainer>
                        <EmailLetterHead />

                        <EmailGreeting>Hi there,</EmailGreeting>

                        <EmailText>
                            Your personal API key for <strong>{orgName}</strong>{" "}
                            was just rotated. The previous key no longer works,
                            so update any tools or AI clients that use it.
                        </EmailText>

                        <EmailText>
                            For your security, the new key is not included in
                            this email. Sign in and open{" "}
                            <strong>Your API Keys</strong> in {orgName}, or use
                            the button below, to view and copy it.
                        </EmailText>

                        <EmailSection>
                            <ButtonLink href={keysUrl}>
                                View Your API Key
                            </ButtonLink>
                        </EmailSection>

                        <EmailText>
                            If you didn't rotate this key, sign in and rotate it
                            again, then contact your administrator.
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

export default IdentityApiKeyRotated;

package br.com.koma.print.core

import kotlin.test.Test
import kotlin.test.assertEquals

class PrintResumeContextTest {
    @Test fun aStoreHintCannotBindAnewInstallation() {
        assertEquals(PrintResumeContext.NEEDS_BINDING, printResumeContext("42", null))
        assertEquals(PrintResumeContext.NEEDS_BINDING, printResumeContext(null, null))
    }

    @Test fun resumeOnlyMatchesAnExistingStoreOrLegacyLink() {
        assertEquals(PrintResumeContext.RESUME_EXISTING, printResumeContext("42", 42))
        assertEquals(PrintResumeContext.DIFFERENT_STORE, printResumeContext("43", 42))
        assertEquals(PrintResumeContext.RESUME_EXISTING, printResumeContext(null, 42))
    }

    @Test fun invalidExplicitStoreDoesNotBecomeALegacyLink() {
        for (input in listOf("", "42x", "-42", "0", "99999999999999999")) {
            assertEquals(PrintResumeContext.INVALID_CONTEXT, printResumeContext(input, 42))
        }
    }
}

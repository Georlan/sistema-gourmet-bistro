package br.com.koma.print.core

enum class PrintResumeContext {
    RESUME_EXISTING, NEEDS_BINDING, DIFFERENT_STORE, INVALID_CONTEXT,
}

/** A store ID in a start link is a routing hint only, never a pairing grant. */
fun printResumeContext(requestedStore: String?, boundStore: Int?): PrintResumeContext {
    val explicit = requestedStore?.toIntOrNull()?.takeIf { it > 0 }
    return when {
        requestedStore != null && explicit == null -> PrintResumeContext.INVALID_CONTEXT
        boundStore == null || boundStore <= 0 -> PrintResumeContext.NEEDS_BINDING
        explicit != null && explicit != boundStore -> PrintResumeContext.DIFFERENT_STORE
        else -> PrintResumeContext.RESUME_EXISTING
    }
}

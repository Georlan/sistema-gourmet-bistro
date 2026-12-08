package br.com.koma.print.core

enum class OperatorPrintAction {
    LINK_STORE,
    ALLOW_BLUETOOTH,
    TURN_ON_BLUETOOTH,
    PAIR_PRINTER,
    CHOOSE_PRINTER,
    TURN_ON_PRINTING,
    RETURN_TO_KOMA,
}

data class OperatorPrintSetup(
    val printer: BluetoothPrinterDevice?,
    val printerToRemember: BluetoothPrinterDevice?,
    val nextAction: OperatorPrintAction,
)

/**
 * A Bluetooth bond is not a live socket and a heartbeat is not proof that
 * paper came out. This projection only chooses the operator's next action.
 */
fun operatorPrintSetup(
    linked: Boolean,
    hasBluetoothPermission: Boolean,
    bluetoothEnabled: Boolean,
    printers: List<BluetoothPrinterDevice>,
    preferredAddress: String,
    automaticPrintingActive: Boolean,
): OperatorPrintSetup {
    val pairedPrinters = printers.filter { it.paired }
    val remembered = pairedPrinters.firstOrNull {
        it.normalizedAddress.equals(preferredAddress, ignoreCase = true)
    }
    // Keep an explicitly selected printer even when unavailable. Never use
    // the disappearance of a saved printer as permission to switch targets.
    val automatic = if (linked && preferredAddress.isBlank() && hasBluetoothPermission && bluetoothEnabled) {
        pairedPrinters.singleOrNull()?.takeIf { it.dispatchable && it.eligibleForAutomaticSelection }
    } else {
        null
    }
    val printer = remembered ?: automatic
    val action = when {
        !linked -> OperatorPrintAction.LINK_STORE
        !hasBluetoothPermission -> OperatorPrintAction.ALLOW_BLUETOOTH
        !bluetoothEnabled -> OperatorPrintAction.TURN_ON_BLUETOOTH
        printer == null && pairedPrinters.isEmpty() -> OperatorPrintAction.PAIR_PRINTER
        printer == null || !printer.dispatchable -> OperatorPrintAction.CHOOSE_PRINTER
        !automaticPrintingActive -> OperatorPrintAction.TURN_ON_PRINTING
        else -> OperatorPrintAction.RETURN_TO_KOMA
    }
    return OperatorPrintSetup(printer, automatic, action)
}

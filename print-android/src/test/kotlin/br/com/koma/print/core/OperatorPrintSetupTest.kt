package br.com.koma.print.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class OperatorPrintSetupTest {
    private val first = BluetoothPrinterDevice("KA-1445", "01:02:03:04:05:06", paired = true, connected = false)
    private val second = BluetoothPrinterDevice("POS80", "11:12:13:14:15:16", paired = true, connected = false)
    private val unknown = second.copy(eligibleForAutomaticSelection = false)

    @Test
    fun bindingAndBluetoothPermissionAreSeparate() {
        val none = operatorPrintSetup(false, false, false, emptyList(), "", false)
        assertEquals(OperatorPrintAction.LINK_STORE, none.nextAction)
        val permission = operatorPrintSetup(true, false, false, listOf(first), "", false)
        assertEquals(OperatorPrintAction.ALLOW_BLUETOOTH, permission.nextAction)
        assertNull(permission.printerToRemember)
        val radio = operatorPrintSetup(true, true, false, listOf(first), "", false)
        assertEquals(OperatorPrintAction.TURN_ON_BLUETOOTH, radio.nextAction)
        assertNull(radio.printerToRemember)
    }

    @Test
    fun singleRecognizedPrinterCanBeRememberedButUnknownAndMultipleRequireChoice() {
        val single = operatorPrintSetup(true, true, true, listOf(first), "", false)
        assertEquals(first, single.printerToRemember)
        assertEquals(OperatorPrintAction.TURN_ON_PRINTING, single.nextAction)
        for (candidates in listOf(listOf(unknown), listOf(first, second))) {
            val mustChoose = operatorPrintSetup(true, true, true, candidates, "", false)
            assertNull(mustChoose.printerToRemember)
            assertEquals(OperatorPrintAction.CHOOSE_PRINTER, mustChoose.nextAction)
        }
    }

    @Test
    fun missingPreferredDoesNotSwitchEvenWhenOnlyOneOtherPrinterRemains() {
        val setup = operatorPrintSetup(true, true, true, listOf(second), first.normalizedAddress, true)
        assertNull(setup.printer)
        assertNull(setup.printerToRemember)
        assertEquals(OperatorPrintAction.CHOOSE_PRINTER, setup.nextAction)
    }

    @Test
    fun staleSavedDeviceWithoutConfirmedBondIsNotPresentedAsAPairedPrinter() {
        val noBond = first.copy(paired = false, connected = false)
        val setup = operatorPrintSetup(true, true, true, listOf(noBond), first.normalizedAddress, false)
        assertNull(setup.printer)
        assertNull(setup.printerToRemember)
        assertEquals(OperatorPrintAction.PAIR_PRINTER, setup.nextAction)
    }

    @Test
    fun pausingDoesNotLoseChosenPrinterAndNoSocketDoesNotBlockOnDemandPrinting() {
        val candidates = listOf(first, second)
        val stopped = operatorPrintSetup(true, true, true, candidates, first.normalizedAddress, false)
        assertEquals(first, stopped.printer)
        assertEquals(OperatorPrintAction.TURN_ON_PRINTING, stopped.nextAction)
        val automatic = operatorPrintSetup(true, true, true, candidates, first.normalizedAddress, true)
        assertEquals(OperatorPrintAction.RETURN_TO_KOMA, automatic.nextAction)
        assertNull(automatic.printerToRemember)
    }
}

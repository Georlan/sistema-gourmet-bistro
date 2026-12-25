import { PresencialControlRow } from './PresencialControlRow';
import type { PresencialControl } from './usePresencialControl';
import { Loader2, RefreshCw } from 'lucide-react';
import React, { useState } from 'react';
import { projectCashierSalonTables } from '../../../domain/cashierSalonProjection';
import { Table } from '../../../types';
import { ONBOARDING_SETUP_MODE_KEY } from '../../onboarding/setupNavigation';
import type { CaixaPanelProps, CashierNotice, CashierTab } from '../cashierContracts';
import { CashierAppearanceSettings } from './CashierAppearanceSettings';
import { CashierInitialSetupPanel } from './CashierInitialSetupPanel';
import { CashierIntegrationsSettings } from './CashierIntegrationsSettings';
import { CashierPrintingSettings } from './CashierPrintingSettings';
import { CashierServiceTaxSettings } from './CashierServiceTaxSettings';
import { ChannelPaymentMethodsSummary } from './ChannelPaymentMethodsPanel';
import { CashierTableDialogs } from './CashierTableDialogs';
import { CashierTableSettings } from './CashierTableSettings';
import { CashierWaiterSettings } from './CashierWaiterSettings';
import type { useCashierSettings } from './useCashierSettings';
import { useCashierTableSettings } from './useCashierTableSettings';

interface Props {
  isWsConnected?: boolean;
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  activeTab: string;
  activeSubTab: string;
  setActiveSubTab: (tab: string) => void;
  showToast: CashierNotice;
  setActiveTab: (tab: CashierTab) => void;
  hasPrinting: boolean;
  hasWaiterApp: boolean;
  presencialEnabled?: boolean;
  presencialControl?: PresencialControl;
  hasPresencialPending?: boolean;
  salonTables: Table[];
  salonTableCards: ReturnType<typeof projectCashierSalonTables>;
  onCreateMesa: CaixaPanelProps['onCreateMesa'];
  onCreateMesas: CaixaPanelProps['onCreateMesas'];
  onUpdateMesa: CaixaPanelProps['onUpdateMesa'];
  onDeleteMesa: CaixaPanelProps['onDeleteMesa'];
  setCheckoutServiceTax: React.Dispatch<React.SetStateAction<boolean>>;
  settings: ReturnType<typeof useCashierSettings>;
}

function openInitialSetup() {
  try {
    sessionStorage.removeItem(ONBOARDING_SETUP_MODE_KEY);
  } catch {
    // O acesso continua disponível mesmo quando o storage do navegador estiver restrito.
  }
  window.location.href = '/ativar?resume=1';
}

export default function CashierSettings({
  isWsConnected = false,
  apiBaseUrl,
  authHeaders,
  activeTab,
  activeSubTab,
  setActiveSubTab,
  showToast,
  setActiveTab,
  hasPrinting,
  hasWaiterApp,
  presencialEnabled=true,presencialControl,hasPresencialPending=false,
  salonTables,
  salonTableCards,
  onCreateMesa,
  onCreateMesas,
  onUpdateMesa,
  onDeleteMesa,
  setCheckoutServiceTax,
  settings,
}: Props) {
  const {
    settingsLoadState,
    taxaServicoAtiva,
    setTaxaServicoAtiva,
    serviceTaxRate,
    setServiceTaxRate,
    unificarViasDelivery,
    setUnificarViasDelivery,
    updateConfiguracoes,
    waiterPermissions,
    printHeader,
    setPrintHeader,
    printFooter,
    setPrintFooter,
    printNamePosition,
    printSettingsSaveState,
    setPrintSettingsSaveState,
    isTestingPrinter,
    fetchConfiguracoes,
    handleTestPrinter,
  } = settings;
  const isAttendance = ['atendimento', 'garcom', 'taxa'].includes(activeSubTab);
  const operationalSettingsTab =
    activeSubTab === 'impressao' || activeSubTab === 'mesas' || activeSubTab === 'garcom' || activeSubTab === 'taxa'
      ? activeSubTab
      : isAttendance ? 'taxa' : null;

  const [configSalSubTab, setConfigSalSubTab] = useState<'pedido' | 'fechamento' | 'atendimento'>('pedido');
  const isTechnicalIntegrations = activeSubTab === 'integracoes' || activeSubTab === 'fiscal';
  const isAppearance = activeSubTab === 'aparencia';
  const isInitialSetup = activeSubTab === 'implantacao';

  const {
    handleDeleteMesa,
    handleUpdateMesaSubmit,
    showAddMesaModal,
    setShowAddMesaModal,
    newMesaId,
    setNewMesaId,
    newMesaCap,
    setNewMesaCap,
    newMesaNome,
    setNewMesaNome,
    editingTable,
    setEditingTable,
    editTableCap,
    setEditTableCap,
    editTableNome,
    setEditTableNome,
    isConfirmingDelete,
    setIsConfirmingDelete,
    tableMutation,
    tableFormError,
    setTableFormError,
    editingTableRuntime,
    handleAddMesaSubmit,
    mesaCreateMode, setMesaCreateMode, mesaRangeFirst, setMesaRangeFirst, mesaRangeLast, setMesaRangeLast, rangePreview, suggestedFirst, batchAvailable,
  } = useCashierTableSettings({
    onUpdateMesa,
    onDeleteMesa,
    salonTableCards,
    salonTables,
    onCreateMesa,
    onCreateMesas,
    showToast,
  });

  const remoteSettingsUnavailable = !isTechnicalIntegrations && operationalSettingsTab && settingsLoadState !== 'loaded';

  return (
    <>
      {isTechnicalIntegrations && activeTab === 'impressao_salao' && (
        <CashierIntegrationsSettings section={activeSubTab === 'fiscal' ? 'fiscal' : 'integrations'} apiBaseUrl={apiBaseUrl} authHeaders={authHeaders} />
      )}

      {!isTechnicalIntegrations && activeTab === 'impressao_salao' && (
        <div className="space-y-5">
          {isAppearance && <CashierAppearanceSettings />}

          {isInitialSetup && (
            <div aria-label="Implantação inicial">
              <CashierInitialSetupPanel
                apiBaseUrl={apiBaseUrl}
                authHeaders={authHeaders}
                onOpenInitialSetup={openInitialSetup}
                setActiveTab={setActiveTab}
                setActiveSubTab={setActiveSubTab}
              />
            </div>
          )}

          {remoteSettingsUnavailable && (
            <div className="rounded-2xl border border-koma-border bg-koma-panel p-8 text-center text-koma-muted">
              {settingsLoadState === 'loading' ? (
                <Loader2 size={22} className="mx-auto mb-3 animate-spin" />
              ) : (
                <RefreshCw size={22} className="mx-auto mb-3" />
              )}
              <p className="text-xs font-bold text-koma-foreground">
                {settingsLoadState === 'loading' ? 'Sincronizando configurações...' : 'Configurações indisponíveis'}
              </p>
              <p className="mx-auto mt-1 max-w-lg text-[10px] leading-relaxed">
                {settingsLoadState === 'loading'
                  ? 'Aguardando os valores reais do restaurante antes de exibir ou permitir alterações.'
                  : 'Os valores locais não serão usados como se fossem configurações do servidor.'}
              </p>
              {settingsLoadState === 'error' && (
                <button
                  type="button"
                  onClick={() => void fetchConfiguracoes()}
                  className="mt-4 rounded-xl border border-koma-border bg-koma-raised px-4 py-2 text-[10px] font-bold text-koma-foreground hover:bg-koma-card"
                >
                  Tentar novamente
                </button>
              )}
            </div>
          )}

          {operationalSettingsTab && settingsLoadState === 'loaded' && (
            <>
              <CashierPrintingSettings
                isWsConnected={isWsConnected}
                printingSettingsTab={operationalSettingsTab}
                hasPrinting={hasPrinting}
                setActiveTab={setActiveTab}
                setActiveSubTab={setActiveSubTab}
                apiBaseUrl={apiBaseUrl}
                authHeaders={authHeaders}
                handleTestPrinter={handleTestPrinter}
                isTestingPrinter={isTestingPrinter}
                printSettingsSaveState={printSettingsSaveState}
                printHeader={printHeader}
                setPrintHeader={setPrintHeader}
                setPrintSettingsSaveState={setPrintSettingsSaveState}
                updateConfiguracoes={updateConfiguracoes}
                printNamePosition={printNamePosition}
                printFooter={printFooter}
                setPrintFooter={setPrintFooter}
                unificarViasDelivery={unificarViasDelivery}
                setUnificarViasDelivery={setUnificarViasDelivery}
              />

              {presencialEnabled&&<CashierTableSettings
                printingSettingsTab={operationalSettingsTab}
                salonTables={salonTables}
                setTableFormError={setTableFormError}
                setShowAddMesaModal={setShowAddMesaModal}
                setEditingTable={setEditingTable}
                setEditTableCap={setEditTableCap}
                setEditTableNome={setEditTableNome}
                setIsConfirmingDelete={setIsConfirmingDelete}
              />}
              {isAttendance && presencialControl&&<PresencialControlRow context="settings" control={presencialControl} hasPending={hasPresencialPending} onOpenPending={()=>{setActiveTab('operacao');setActiveSubTab('mesas');}}/>}

              <CashierServiceTaxSettings
                printingSettingsTab={isAttendance ? 'taxa' : operationalSettingsTab}
                taxaServicoAtiva={taxaServicoAtiva}
                serviceTaxRate={serviceTaxRate}
                setTaxaServicoAtiva={setTaxaServicoAtiva}
                setCheckoutServiceTax={setCheckoutServiceTax}
                updateConfiguracoes={updateConfiguracoes}
                setServiceTaxRate={setServiceTaxRate}
              />
              {isAttendance && (
                <ChannelPaymentMethodsSummary
                  apiBaseUrl={apiBaseUrl}
                  authHeaders={authHeaders}
                  onManagePaymentMethods={() => {
                    setActiveTab('cardapio_digital');
                    setActiveSubTab('cardapio_pagamentos');
                  }}
                />
              )}
              {isAttendance && hasWaiterApp && (
                <details className="rounded-2xl border border-koma-border bg-koma-panel p-5" open={activeSubTab === 'garcom' ? true : undefined}>
                  <summary className="cursor-pointer text-sm font-bold text-koma-foreground">App do Garçom — permissões</summary>
                  <div className="mt-4">
                    <CashierWaiterSettings
                      printingSettingsTab="garcom"
                      hasPrinting={hasPrinting}
                      setConfigSalSubTab={setConfigSalSubTab}
                      configSalSubTab={configSalSubTab}
                      waiterPermissions={waiterPermissions}
                      updateConfiguracoes={updateConfiguracoes}
                    />

                  </div>
                </details>
              )}
            </>
          )}
        </div>
      )}
      <CashierTableDialogs
        mesaCreateMode={mesaCreateMode} setMesaCreateMode={setMesaCreateMode}
        mesaRangeFirst={mesaRangeFirst} setMesaRangeFirst={setMesaRangeFirst}
        mesaRangeLast={mesaRangeLast} setMesaRangeLast={setMesaRangeLast}
        rangePreview={rangePreview} suggestedFirst={suggestedFirst} batchAvailable={batchAvailable}
        handleDeleteMesa={handleDeleteMesa}
        handleUpdateMesaSubmit={handleUpdateMesaSubmit}
        showAddMesaModal={showAddMesaModal}
        tableMutation={tableMutation}
        setShowAddMesaModal={setShowAddMesaModal}
        handleAddMesaSubmit={handleAddMesaSubmit}
        newMesaId={newMesaId}
        setNewMesaId={setNewMesaId}
        setTableFormError={setTableFormError}
        newMesaCap={newMesaCap}
        setNewMesaCap={setNewMesaCap}
        newMesaNome={newMesaNome}
        setNewMesaNome={setNewMesaNome}
        tableFormError={tableFormError}
        editingTable={editingTable}
        setEditingTable={setEditingTable}
        setIsConfirmingDelete={setIsConfirmingDelete}
        editTableCap={editTableCap}
        editTableNome={editTableNome}
        editingTableRuntime={editingTableRuntime}
        isConfirmingDelete={isConfirmingDelete}
        setEditTableNome={setEditTableNome}
        setEditTableCap={setEditTableCap}
      />
    </>
  );
}

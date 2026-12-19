import { useCallback, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { api, setAuthToken } from './api/client';
import { invalidateAllMilitaryFitQueries, queryKeys } from './api/queryClient';
import {
  resolveTraineeTarget,
  type AgentActionStep,
  type AgentDispatchCommand,
  type AssessmentsAgentCommand,
  type MlAgentCommand,
  type PoseAgentCommand,
  type ReportsAgentCommand,
  type TraineesAgentCommand,
} from './agent/agentActions';
import { AssessmentsView } from './components/AssessmentsView';
import { AuthModal } from './components/AuthModal';
import { FaceEnrollModal } from './components/FaceEnrollModal';
import { FloatingAiAgent, type StepExecutionResult } from './components/FloatingAiAgent';
import { HandGestureController } from './components/HandGestureController';
import { MlAnalyticsView } from './components/MlAnalyticsView';
import { OverviewDashboard } from './components/OverviewDashboard';
import { PoseStudioView } from './components/PoseStudioView';
import { RecommendationsReportsView } from './components/RecommendationsReportsView';
import { Sidebar, type NavSection } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { TraineesView } from './components/TraineesView';
import {
  TraineeVoiceCallModal,
  type TraineeCallLaunchConfig,
} from './components/TraineeVoiceCallModal';
import type { AuthUser } from './types/domain';

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authInitialMode, setAuthInitialMode] = useState<'setup' | 'login' | 'face' | 'register' | undefined>(
    undefined
  );
  const [faceEnrollOpen, setFaceEnrollOpen] = useState(false);
  const [handControlEnabled, setHandControlEnabled] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  const overviewQuery = useQuery({
    queryKey: queryKeys.overview,
    queryFn: api.getOverview,
  });
  const traineesQuery = useQuery({
    queryKey: queryKeys.trainees,
    queryFn: () => api.getTrainees(),
  });

  const overview = overviewQuery.data ?? null;
  const trainees = traineesQuery.data?.trainees ?? [];
  const loading = overviewQuery.isLoading || traineesQuery.isLoading;
  const queryError = overviewQuery.error ?? traineesQuery.error;
  const error = queryError
    ? queryError instanceof Error
      ? queryError.message
      : 'Unable to reach MILITARY-FIT AI API.'
    : null;

  const [selectedTraineeId, setSelectedTraineeId] = useState<string | null>(null);
  const [createTraineeTrigger, setCreateTraineeTrigger] = useState(0);
  const [callModalOpen, setCallModalOpen] = useState(false);
  const [callLaunchConfig, setCallLaunchConfig] = useState<TraineeCallLaunchConfig | null>(null);

  // Imperative autonomous agent dispatch slots per view
  const cmdSeqRef = useRef(0);
  const [traineesCmd, setTraineesCmd] = useState<AgentDispatchCommand<TraineesAgentCommand> | null>(null);
  const [assessmentsCmd, setAssessmentsCmd] =
    useState<AgentDispatchCommand<AssessmentsAgentCommand> | null>(null);
  const [mlCmd, setMlCmd] = useState<AgentDispatchCommand<MlAgentCommand> | null>(null);
  const [poseCmd, setPoseCmd] = useState<AgentDispatchCommand<PoseAgentCommand> | null>(null);
  const [reportsCmd, setReportsCmd] = useState<AgentDispatchCommand<ReportsAgentCommand> | null>(null);

  const nextCommandId = () => {
    cmdSeqRef.current += 1;
    return cmdSeqRef.current;
  };

  const refreshCoreData = useCallback(async () => {
    await invalidateAllMilitaryFitQueries();
  }, []);

  function openAuth(initial?: 'setup' | 'login' | 'face' | 'register') {
    setAuthInitialMode(initial);
    setAuthModalOpen(true);
  }

  function handleAuthenticated(token: string, nextUser: AuthUser) {
    setAuthToken(token);
    setUser(nextUser);
  }

  function handleLogout() {
    setAuthToken(null);
    setUser(null);
  }

  function handleInspectTrainee(id: string) {
    setSelectedTraineeId(id);
    setActiveSection('trainees');
  }

  const openTraineeCall = useCallback((config: TraineeCallLaunchConfig) => {
    setCallLaunchConfig(config);
    setCallModalOpen(true);
  }, []);

  const executeAgentStep = useCallback(
    async (step: AgentActionStep): Promise<StepExecutionResult> => {
      switch (step.type) {
        case 'navigate':
          setActiveSection(step.section);
          return { status: 'done' };

        case 'filter_trainees':
          setActiveSection('trainees');
          setTraineesCmd({
            id: nextCommandId(),
            payload: {
              kind: 'filter',
              platoon: step.platoon,
              tier: step.tier,
              search: step.search,
            },
          });
          return { status: 'done' };

        case 'inspect_trainee': {
          const target = resolveTraineeTarget(trainees, {
            traineeId: step.traineeId,
            traineeName: step.traineeName,
            selector: step.selector,
          });
          setActiveSection('trainees');
          if (!target) {
            return { status: 'error', note: 'Matching trainee not found in roster.' };
          }
          setSelectedTraineeId(target.id);
          return { status: 'done' };
        }

        case 'open_add_trainee':
          setActiveSection('trainees');
          if (!user) {
            openAuth('login');
            return { status: 'auth_required', note: 'Sign in required to add trainees.' };
          }
          setCreateTraineeTrigger((n) => n + 1);
          return { status: 'done' };

        case 'create_trainee':
          setActiveSection('trainees');
          if (!user) {
            openAuth('login');
            return { status: 'auth_required', note: 'Sign in required to create trainee records.' };
          }
          await api.createTrainee({
            serviceId: step.serviceId,
            fullName: step.fullName,
            rank: step.rank,
            platoon: step.platoon,
            specialty: step.specialty,
            age: step.age,
            heightCm: step.heightCm,
            weightKg: step.weightKg,
            restingHr: step.restingHr,
            attendancePct: step.attendancePct,
            status: 'Active',
            notes: step.notes,
          });
          await refreshCoreData();
          return { status: 'done' };

        case 'prefill_assessment': {
          setActiveSection('assessments');
          const target = step.traineeName
            ? resolveTraineeTarget(trainees, { traineeName: step.traineeName })
            : null;
          if (step.submit && !user) {
            openAuth('login');
            return { status: 'auth_required', note: 'Sign in required to submit assessments.' };
          }
          setAssessmentsCmd({
            id: nextCommandId(),
            payload: {
              kind: 'prefill',
              traineeId: target?.id,
              pushups: step.pushups,
              situps: step.situps,
              pullups: step.pullups,
              plankSec: step.plankSec,
              runMinutes: step.runMinutes,
              runSeconds: step.runSeconds,
              notes: step.notes,
              submit: step.submit,
            },
          });
          return { status: 'done' };
        }

        case 'filter_assessments': {
          setActiveSection('assessments');
          const target =
            step.traineeName && step.traineeName.toLowerCase() !== 'all'
              ? resolveTraineeTarget(trainees, { traineeName: step.traineeName })
              : null;
          setAssessmentsCmd({
            id: nextCommandId(),
            payload: {
              kind: 'filter',
              traineeId: target?.id ?? 'All',
            },
          });
          return { status: 'done' };
        }

        case 'run_ml_prediction':
          setActiveSection('ml');
          setMlCmd({
            id: nextCommandId(),
            payload: {
              kind: 'predict',
              preset: step.preset,
              metrics: {
                pushups: step.pushups,
                situps: step.situps,
                pullups: step.pullups,
                plankSec: step.plankSec,
                run2MileSec: step.run2MileSec,
                bmi: step.bmi,
                restingHr: step.restingHr,
                attendancePct: step.attendancePct,
                age: step.age,
              },
            },
          });
          return { status: 'done' };

        case 'set_kmeans_clusters':
          setActiveSection('ml');
          setMlCmd({
            id: nextCommandId(),
            payload: { kind: 'cluster', k: step.k },
          });
          return { status: 'done' };

        case 'control_pose_studio': {
          setActiveSection('pose');
          const target = step.traineeName
            ? resolveTraineeTarget(trainees, { traineeName: step.traineeName })
            : null;
          setPoseCmd({
            id: nextCommandId(),
            payload: {
              exercise: step.exercise,
              action: step.action,
              facingMode: step.facingMode,
              traineeId: target?.id,
            },
          });
          return { status: 'done' };
        }

        case 'filter_reports':
          setActiveSection('reports');
          setReportsCmd({
            id: nextCommandId(),
            payload: {
              category: step.category,
              priority: step.priority,
            },
          });
          return { status: 'done' };

        case 'export_report': {
          setActiveSection('reports');
          const link = document.createElement('a');
          link.href = `/api/reports/export?format=${step.format}`;
          link.download = `military-fit-readiness-report.${step.format}`;
          document.body.appendChild(link);
          link.click();
          link.remove();
          return { status: 'done' };
        }

        case 'open_auth':
          openAuth(step.tab ?? 'login');
          return { status: 'done' };

        case 'open_face_enroll':
          if (!user) {
            openAuth('login');
            return { status: 'auth_required', note: 'Sign in first before enrolling Face ID.' };
          }
          setFaceEnrollOpen(true);
          return { status: 'done' };

        case 'call_trainee': {
          let target = resolveTraineeTarget(trainees, {
            traineeId: step.traineeId,
            traineeName: step.traineeName,
            selector: step.selector,
          });
          if (!target && selectedTraineeId) {
            target = trainees.find((t) => t.id === selectedTraineeId) ?? null;
          }
          if (!target && trainees.length > 0) {
            target = trainees[0];
          }
          if (!target) {
            return { status: 'error', note: 'Matching trainee not found in roster.' };
          }
          setSelectedTraineeId(target.id);
          setActiveSection('trainees');
          openTraineeCall({
            traineeId: target.id,
            phoneNumber: step.phoneNumber,
            focusTopic: step.focusTopic,
            voiceName: step.voiceName,
            autoConnect: true,
          });
          return { status: 'done' };
        }

        case 'wait':
          await new Promise((r) => setTimeout(r, step.ms));
          return { status: 'done' };
      }
    },
    [trainees, selectedTraineeId, user, refreshCoreData, openTraineeCall]
  );

  const topBarAction =
    activeSection === 'overview'
      ? {
          label: 'Log Assessment',
          onClick: () => setActiveSection('assessments'),
        }
      : activeSection === 'trainees'
        ? {
            label: 'Add Trainee',
            onClick: () => setCreateTraineeTrigger((n) => n + 1),
          }
        : undefined;

  return (
    <MotionConfig reducedMotion="user">
      <div className="tactical-grid-bg flex min-h-screen text-[#121A15]">
        <Sidebar
          activeSection={activeSection}
          onSelect={setActiveSection}
          user={user}
          onOpenAuth={() => openAuth('login')}
          onOpenFaceEnroll={() => setFaceEnrollOpen(true)}
          onLogout={handleLogout}
          handControlEnabled={handControlEnabled}
          onToggleHandControl={() => setHandControlEnabled((v) => !v)}
          mobileOpen={mobileMenuOpen}
          onCloseMobile={() => setMobileMenuOpen(false)}
        />

        <div className="flex min-w-0 flex-1 flex-col">
          <TopBar
            activeSection={activeSection}
            user={user}
            loading={loading}
            handControlEnabled={handControlEnabled}
            onToggleHandControl={() => setHandControlEnabled((v) => !v)}
            onOpenMobileMenu={() => setMobileMenuOpen(true)}
            onOpenAuth={() => openAuth('login')}
            primaryAction={topBarAction}
          />

          <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 lg:px-8 lg:py-8">
            {error && (
              <div
                role="alert"
                className="mb-6 flex items-center justify-between rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
              >
                <span>{error}</span>
                <button
                  type="button"
                  onClick={refreshCoreData}
                  className="text-xs font-semibold underline"
                >
                  Retry
                </button>
              </div>
            )}

            <AnimatePresence mode="wait">
              <motion.div
                key={activeSection}
                initial={activeSection === 'overview' ? false : { opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={activeSection === 'overview' ? { opacity: 1 } : { opacity: 0, y: -6 }}
                transition={{
                  duration: activeSection === 'overview' ? 0 : 0.18,
                  ease: [0.16, 1, 0.3, 1],
                }}
              >
                {activeSection === 'overview' && (
                  <OverviewDashboard
                    overview={overview}
                    trainees={trainees}
                    loading={loading}
                    onNavigate={setActiveSection}
                    onInspectTrainee={handleInspectTrainee}
                  />
                )}

                {activeSection === 'trainees' && (
                  <TraineesView
                    trainees={trainees}
                    user={user}
                    selectedTraineeId={selectedTraineeId}
                    onSelectTrainee={setSelectedTraineeId}
                    onCallTrainee={(traineeId) => openTraineeCall({ traineeId, autoConnect: false })}
                    onRequireAuth={() => openAuth('login')}
                    onRefresh={refreshCoreData}
                    openCreateTrigger={createTraineeTrigger}
                    agentCommand={traineesCmd}
                  />
                )}

                {activeSection === 'assessments' && (
                  <AssessmentsView
                    trainees={trainees}
                    user={user}
                    onRequireAuth={() => openAuth('login')}
                    onRefreshAll={refreshCoreData}
                    agentCommand={assessmentsCmd}
                  />
                )}

                {activeSection === 'ml' && (
                  <MlAnalyticsView
                    user={user}
                    onRequireAuth={() => openAuth('login')}
                    onRefreshAll={refreshCoreData}
                    agentCommand={mlCmd}
                  />
                )}

                {activeSection === 'pose' && (
                  <PoseStudioView
                    trainees={trainees}
                    user={user}
                    onRequireAuth={() => openAuth('login')}
                    onRefreshAll={refreshCoreData}
                    agentCommand={poseCmd}
                  />
                )}

                {activeSection === 'reports' && (
                  <RecommendationsReportsView
                    overview={overview}
                    user={user}
                    onRequireAuth={() => openAuth('login')}
                    agentCommand={reportsCmd}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>

      <AuthModal
        open={authModalOpen}
        initialMode={authInitialMode}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />

      <FaceEnrollModal
        open={faceEnrollOpen}
        user={user}
        onClose={() => setFaceEnrollOpen(false)}
        onUserUpdated={setUser}
      />

      <TraineeVoiceCallModal
        open={callModalOpen}
        config={callLaunchConfig}
        trainees={trainees}
        user={user}
        onRequireAuth={() => openAuth('login')}
        onRefresh={refreshCoreData}
        onClose={() => setCallModalOpen(false)}
      />

      <FloatingAiAgent currentSection={activeSection} onExecuteStep={executeAgentStep} />

      <HandGestureController
        enabled={handControlEnabled}
        activeSection={activeSection}
        onChangeSection={setActiveSection}
        onClose={() => setHandControlEnabled(false)}
      />
      </div>
    </MotionConfig>
  );
}

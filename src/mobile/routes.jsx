import { Route } from 'react-router-dom';
import { PrivateRoute } from '@shared/components/RouteGuards.jsx';
import MorningWorkUnlockGate from '@mobile/components/MorningWorkUnlockGate.jsx';
import MobileWorkerHomePage from '@mobile/pages/MobileWorkerHomePage.jsx';
import MobileWorkerAttendancePage from '@mobile/pages/MobileWorkerAttendancePage.jsx';
import MobileWorkerTasksPage from '@mobile/pages/MobileWorkerTasksPage.jsx';
import MobileWorkerTaskSurveyPage from '@mobile/pages/MobileWorkerTaskSurveyPage.jsx';
import MobileWorkerKebersihanPage from '@mobile/pages/MobileWorkerKebersihanPage.jsx';
import MobileWorkerCalendarPage from '@mobile/pages/MobileWorkerCalendarPage.jsx';
import MobileWorkerProfilePage from '@mobile/pages/MobileWorkerProfilePage.jsx';
import MobileWorkerRiwayatPage from '@mobile/pages/MobileWorkerRiwayatPage.jsx';
import MobileWorkerLeavePage from '@mobile/pages/MobileWorkerLeavePage.jsx';
import MobileWorkerKasbonPage from '@mobile/pages/MobileWorkerKasbonPage.jsx';
import MobileWorkerPayslipPage from '@mobile/pages/MobileWorkerPayslipPage.jsx';
import MobileWorkerGroomingPage from '@mobile/pages/MobileWorkerGroomingPage.jsx';
import MobileWorkerOvertimePage from '@mobile/pages/MobileWorkerOvertimePage.jsx';
import MobileWorkerAgendaDetailPage from '@mobile/pages/MobileWorkerAgendaDetailPage.jsx';
import Academy from '@mobile/academy/index.jsx';
import AcademyTraining from '@mobile/academy/components/TrainingDetail.jsx';
import AcademyAnswers from '@mobile/academy/components/AnswerReview.jsx';
import AcademyTest from '@mobile/academy/components/TestPage.jsx';
import AcademyFeedback from '@mobile/academy/components/FeedbackPage.jsx';
import AcademyVideo from '@mobile/academy/components/VideoPage.jsx';
import AcademyPenilaian from '@mobile/academy/penilaian/index.jsx';
import AcademyMentorBatch from '@mobile/academy/penilaian/MentorBatch.jsx';
import AcademyMentorScore from '@mobile/academy/penilaian/MentorScore.jsx';
import AcademyOjtObserve from '@mobile/academy/penilaian/OjtObserve.jsx';

function withMorningUnlock(page) {
  return (
    <PrivateRoute companyIds={[3]}>
      <MorningWorkUnlockGate>{page}</MorningWorkUnlockGate>
    </PrivateRoute>
  );
}

const mobileRoutes = [
  <Route
    key="mobile-home"
    path="/mobile-worker"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerHomePage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-attendance"
    path="/mobile-worker/attendance"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerAttendancePage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-tasks"
    path="/mobile-worker/tasks"
    element={withMorningUnlock(<MobileWorkerTasksPage />)}
  />,
  <Route
    key="mobile-agenda-detail"
    path="/mobile-worker/agenda/:id"
    element={withMorningUnlock(<MobileWorkerAgendaDetailPage />)}
  />,
  <Route
    key="mobile-survey"
    path="/mobile-worker/tasks/:assignmentId/survey"
    element={withMorningUnlock(<MobileWorkerTaskSurveyPage />)}
  />,
  <Route
    key="mobile-kebersihan"
    path="/mobile-worker/kebersihan"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerKebersihanPage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-calendar"
    path="/mobile-worker/calendar"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerCalendarPage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-profile"
    path="/mobile-worker/profile"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerProfilePage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-riwayat"
    path="/mobile-worker/riwayat"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerRiwayatPage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-leave"
    path="/mobile-worker/leave"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerLeavePage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-kasbon"
    path="/mobile-worker/kasbon"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerKasbonPage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-payslip"
    path="/mobile-worker/payslip"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerPayslipPage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-overtime"
    path="/mobile-worker/overtime"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerOvertimePage />
      </PrivateRoute>
    }
  />,
  <Route
    key="mobile-grooming"
    path="/mobile-worker/grooming"
    element={
      <PrivateRoute companyIds={[3]}>
        <MobileWorkerGroomingPage />
      </PrivateRoute>
    }
  />,
  // Alora Academy: rute Waschen Mobile (App.jsx) dengan awalan /mobile-worker.
  ...[
    ['/mobile-worker/academy', Academy],
    ['/mobile-worker/academy/penilaian', AcademyPenilaian],
    ['/mobile-worker/academy/penilaian/mentor/batch/:batchId', AcademyMentorBatch],
    ['/mobile-worker/academy/penilaian/mentor/:id', AcademyMentorScore],
    ['/mobile-worker/academy/penilaian/ojt/:id', AcademyOjtObserve],
    ['/mobile-worker/academy/library/:videoId', AcademyVideo],
    ['/mobile-worker/academy/:id/video/:videoId', AcademyVideo],
    ['/mobile-worker/academy/:id', AcademyTraining],
    ['/mobile-worker/academy/:id/answers', AcademyAnswers],
    ['/mobile-worker/academy/:id/test/:phase', AcademyTest],
    ['/mobile-worker/academy/:id/feedback', AcademyFeedback],
  ].map(([path, Page]) => (
    <Route
      key={path}
      path={path}
      element={
        <PrivateRoute companyIds={[3]}>
          <Page />
        </PrivateRoute>
      }
    />
  )),
];

export default mobileRoutes;

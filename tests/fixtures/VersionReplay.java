import com.jhict.common.core.exception.ServiceException;
import com.jhict.sale.api.dto.order.SaleOrderMasterReviseRequestDTO;
import com.jhict.sale.api.dto.order.SaleOrderMasterUpdateDTO;
import com.jhict.sale.api.entity.order.SaleOrderMaster;
import com.jhict.sale.order.mapper.SaleOrderMasterMapper;
import com.jhict.sale.order.service.SaleOrderMasterService;
import java.lang.reflect.Proxy;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;

// Execute the generated service. Only the persistence boundary is simulated here.
public class VersionReplay extends SaleOrderMasterService {
    private final AtomicInteger version = new AtomicInteger(130);
    private final AtomicInteger attempts = new AtomicInteger();
    private volatile CyclicBarrier afterRead;
    private Integer affectedRows;

    private VersionReplay() {
        baseMapper = (SaleOrderMasterMapper) Proxy.newProxyInstance(
                getClass().getClassLoader(), new Class<?>[]{SaleOrderMasterMapper.class},
                (proxy, method, args) -> {
                    if (method.getName().equals("selectActiveById")) {
                        SaleOrderMaster entity = new SaleOrderMaster();
                        entity.setId((String) args[0]);
                        entity.setRevision(version.get());
                        if (afterRead != null) afterRead.await(5, TimeUnit.SECONDS);
                        return entity;
                    }
                    if (method.getName().equals("updateAtomic")) {
                        attempts.incrementAndGet();
                        if (affectedRows != null) return affectedRows;
                        int submitted = (Integer) args[2];
                        return version.compareAndSet(submitted, submitted + 1) ? 1 : 0;
                    }
                    throw new AssertionError(method.getName());
                });
    }

    private boolean submit(boolean command, Integer revision) {
        try {
            if (command) {
                SaleOrderMasterReviseRequestDTO request = new SaleOrderMasterReviseRequestDTO();
                request.setExpectedRevision(revision);
                revise("order", request);
            } else {
                SaleOrderMasterUpdateDTO dto = new SaleOrderMasterUpdateDTO();
                dto.setId("order");
                dto.setRevision(revision);
                updateById(dto);
            }
            return true;
        } catch (ServiceException conflict) {
            return false;
        }
    }

    private void exercise(boolean command) throws Exception {
        if (submit(command, null) || submit(command, 131) || attempts.get() != 0)
            throw new AssertionError("missing or future version reached persistence");
        afterRead = new CyclicBarrier(2);
        ExecutorService threads = Executors.newFixedThreadPool(2);
        try {
            Future<Boolean> first = threads.submit(() -> submit(command, 130));
            Future<Boolean> second = threads.submit(() -> submit(command, 130));
            if (first.get() == second.get() || attempts.get() != 2 || version.get() != 131)
                throw new AssertionError("concurrent writers must have exactly one winner");
        } finally {
            threads.shutdownNow();
            afterRead = null;
        }
        // Simulate a lost acknowledgement by sending the original form again.
        if (submit(command, 130) || attempts.get() != 2 || version.get() != 131)
            throw new AssertionError("retry must preserve the original version");
        for (int count : new int[]{0, 2}) {
            affectedRows = count;
            if (submit(command, 131)) throw new AssertionError("unexpected success for rows=" + count);
        }
        affectedRows = null;
        if (!submit(command, 131) || version.get() != 132 || attempts.get() != 5)
            throw new AssertionError("fresh edit after conflict should succeed");
    }

    public static void main(String[] args) throws Exception {
        new VersionReplay().exercise(false);
        new VersionReplay().exercise(true);
    }
}
